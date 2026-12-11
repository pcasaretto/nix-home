use std::{
    ffi::{CStr, c_char, c_int, c_uint, c_void},
    ptr::NonNull,
};

use anyhow::{Context, Result, bail, ensure};

use super::matcher::{MAX_SUBTITLE_BYTES, episode_set, is_multipart};

#[repr(C)]
struct Archive {
    _opaque: [u8; 0],
}

#[repr(C)]
struct Entry {
    _opaque: [u8; 0],
}

#[link(name = "archive")]
unsafe extern "C" {
    fn archive_read_new() -> *mut Archive;
    fn archive_read_support_format_zip(a: *mut Archive) -> c_int;
    fn archive_read_support_format_rar(a: *mut Archive) -> c_int;
    fn archive_read_support_format_rar5(a: *mut Archive) -> c_int;
    fn archive_read_support_format_7zip(a: *mut Archive) -> c_int;
    fn archive_read_open_memory(a: *mut Archive, b: *const c_void, n: usize) -> c_int;
    fn archive_read_next_header(a: *mut Archive, e: *mut *mut Entry) -> c_int;
    fn archive_entry_pathname(e: *mut Entry) -> *const c_char;
    fn archive_entry_filetype(e: *mut Entry) -> c_uint;
    fn archive_entry_hardlink(e: *mut Entry) -> *const c_char;
    fn archive_entry_size(e: *mut Entry) -> i64;
    fn archive_read_data(a: *mut Archive, b: *mut c_void, n: usize) -> isize;
    fn archive_read_free(a: *mut Archive) -> c_int;
}

const ARCHIVE_EOF: c_int = 1;
const AE_IFREG: c_uint = 0o100000;
const MAX_ENTRIES: usize = 4096;
const MAX_DECLARED_SIZE: u64 = 64 * 1024 * 1024;

struct Handle(NonNull<Archive>);

impl Drop for Handle {
    fn drop(&mut self) {
        // A handle is created once by libarchive and consumed only here.
        unsafe { archive_read_free(self.0.as_ptr()) };
    }
}

pub(super) fn subtitle_member(data: &[u8], expected: &[(u32, u32)]) -> Result<(String, Vec<u8>)> {
    ensure!(
        data.len() <= MAX_SUBTITLE_BYTES,
        "archive exceeds 16 MiB limit"
    );
    let handle = Handle(
        NonNull::new(unsafe { archive_read_new() }).context("libarchive allocation failed")?,
    );
    let a = handle.0.as_ptr();
    // The input slice outlives this handle. Only the detected format is enabled:
    // no general-purpose extraction, external filters, or recursive archive reads.
    let status = unsafe {
        if data.starts_with(b"PK\x03\x04") {
            archive_read_support_format_zip(a)
        } else if data.starts_with(b"Rar!\x1a\x07\x01\x00") {
            archive_read_support_format_rar5(a)
        } else if data.starts_with(b"Rar!\x1a\x07\x00") {
            archive_read_support_format_rar(a)
        } else if data.starts_with(b"7z\xbc\xaf\x27\x1c") {
            archive_read_support_format_7zip(a)
        } else {
            bail!("unsupported subtitle archive");
        }
    };
    ensure!(status == 0, "subtitle archive format is not available");
    ensure!(
        unsafe { archive_read_open_memory(a, data.as_ptr().cast(), data.len()) } == 0,
        "invalid subtitle archive"
    );

    let mut entry = std::ptr::null_mut();
    let mut count = 0;
    let mut declared_size = 0u64;
    let mut best: Option<(u8, String, Vec<u8>)> = None;
    let mut ambiguous = false;
    loop {
        // A successfully returned entry and its strings are borrowed until the next header.
        let status = unsafe { archive_read_next_header(a, &mut entry) };
        if status == ARCHIVE_EOF {
            break;
        }
        ensure!(status == 0 && !entry.is_null(), "invalid archive entry");
        count += 1;
        ensure!(count <= MAX_ENTRIES, "archive contains too many entries");
        let declared = unsafe { archive_entry_size(entry) };
        declared_size = declared_size.saturating_add(declared.max(0) as u64);
        ensure!(
            declared_size <= MAX_DECLARED_SIZE,
            "archive exceeds its decompression budget"
        );
        if unsafe {
            archive_entry_filetype(entry) != AE_IFREG || !archive_entry_hardlink(entry).is_null()
        } {
            continue;
        }
        let name_ptr = unsafe { archive_entry_pathname(entry) };
        if name_ptr.is_null() {
            continue;
        }
        let Ok(name) = unsafe { CStr::from_ptr(name_ptr) }.to_str() else {
            continue;
        };
        let basename = name.rsplit(['/', '\\']).next().unwrap_or(name);
        let Some((_, format)) = basename.rsplit_once('.') else {
            continue;
        };
        if !["srt", "ass", "ssa", "vtt"]
            .iter()
            .any(|known| format.eq_ignore_ascii_case(known))
            || is_multipart(basename)
            || crate::media::is_partial(basename)
        {
            continue;
        }

        let coordinates = episode_set(basename);
        let rank = if expected.is_empty() {
            1
        } else if coordinates == expected {
            2
        } else if expected.len() == 1 && coordinates.is_empty() {
            1
        } else {
            continue;
        };
        if let Some((best_rank, _, _)) = &best {
            if rank < *best_rank {
                continue;
            }
            if rank == *best_rank {
                ambiguous = true;
                continue;
            }
            drop(best.take());
        }
        ensure!(
            declared <= MAX_SUBTITLE_BYTES as i64,
            "subtitle archive member exceeds 16 MiB limit"
        );
        let mut bytes = Vec::with_capacity(declared.max(0) as usize);
        let mut chunk = [0u8; 8192];
        loop {
            let n = unsafe { archive_read_data(a, chunk.as_mut_ptr().cast(), chunk.len()) };
            if n == 0 {
                break;
            }
            ensure!(n > 0, "archive member read failed");
            ensure!(
                bytes.len() + n as usize <= MAX_SUBTITLE_BYTES,
                "subtitle archive member exceeds 16 MiB limit"
            );
            bytes.extend_from_slice(&chunk[..n as usize]);
        }
        best = Some((rank, basename.to_owned(), bytes));
        ambiguous = false;
    }
    ensure!(!ambiguous, "archive contains ambiguous subtitle members");
    best.map(|(_, name, bytes)| (name, bytes))
        .context("archive contains no relevant supported subtitle member")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_an_archive_outside_the_supported_formats() {
        assert!(subtitle_member(b"<!doctype html>", &[]).is_err());
    }
}
