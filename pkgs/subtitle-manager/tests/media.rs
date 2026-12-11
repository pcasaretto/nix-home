use std::fs;

use subtitle_manager::media::inspect;

#[path = "support/bitmap.rs"]
mod bitmap;
use bitmap::bitmap_video;

#[test]
fn bitmap_tracks_count_as_explicit_full_coverage_but_not_translation_sources() {
    let dir = tempfile::tempdir().unwrap();
    let pt = bitmap_video(dir.path(), "por", "Brazilian Portuguese", "0");
    let coverage = inspect(&pt, None, None).unwrap();
    assert!(coverage.coverage.unwrap().contains("Brazilian Portuguese"));
    assert!(coverage.sources.is_empty());

    let foreign = bitmap_video(dir.path(), "eng", "English", "0");
    let info = inspect(&foreign, None, None).unwrap();
    assert!(info.coverage.is_none());
    assert!(info.sources.is_empty());
    assert!(
        info.notes
            .iter()
            .any(|note| note.contains("image subtitle"))
    );

    let forced = bitmap_video(dir.path(), "por", "Brazilian Portuguese", "forced");
    assert!(inspect(&forced, None, None).unwrap().coverage.is_none());
}

#[test]
fn malformed_target_sidecar_and_unreadable_media_do_not_establish_absence() {
    let dir = tempfile::tempdir().unwrap();
    let video = bitmap_video(dir.path(), "eng", "English", "0");
    let stem = video.file_stem().unwrap().to_str().unwrap();
    let bad = dir.path().join(format!("{stem}.pt-BR.srt"));
    fs::write(&bad, b"1\n00:00:71,000 --> 00:00:72,000\nOla\n").unwrap();
    assert!(format!("{:#}", inspect(&video, None, None).unwrap_err()).contains("sidecar conflict"));
    let unreadable = dir.path().join("unreadable.mkv");
    fs::write(&unreadable, b"not a video").unwrap();
    assert!(format!("{:#}", inspect(&unreadable, None, None).unwrap_err()).contains("ffprobe"));
}
