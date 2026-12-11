use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

pub fn bitmap_video(dir: &Path, language: &str, title: &str, disposition: &str) -> PathBuf {
    let pgs = dir.join("subtitle.sup");
    let video = dir.join(format!("{language}-{disposition}.mkv"));
    // A one-pixel PGS subtitle: composition, window, palette, object, end.
    let segments: [(u8, &[u8]); 5] = [
        (
            0x16,
            &[
                7, 128, 4, 56, 16, 0, 0, 128, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0,
            ],
        ),
        (0x17, &[1, 0, 0, 0, 0, 0, 0, 1, 0, 1]),
        (0x14, &[0, 0, 1, 234, 128, 128, 255]),
        (0x15, &[0, 0, 0, 192, 0, 0, 7, 0, 1, 0, 1, 1, 0, 0]),
        (0x80, &[]),
    ];
    let mut bytes = Vec::new();
    for (kind, data) in segments {
        bytes.extend(b"PG");
        bytes.extend([0; 8]); // PTS and DTS
        bytes.push(kind);
        bytes.extend((data.len() as u16).to_be_bytes());
        bytes.extend(data);
    }
    fs::write(&pgs, bytes).unwrap();
    let output = Command::new("ffmpeg")
        .args([
            "-nostdin",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=black:size=32x32:rate=10:duration=1",
            "-f",
            "sup",
            "-i",
        ])
        .arg(pgs)
        .args([
            "-map",
            "0:v",
            "-map",
            "1:0",
            "-c:v",
            "ffv1",
            "-c:s",
            "copy",
            "-metadata:s:s:0",
            &format!("language={language}"),
            "-metadata:s:s:0",
            &format!("title={title}"),
            "-disposition:s:0",
            disposition,
        ])
        .arg(&video)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    video
}
