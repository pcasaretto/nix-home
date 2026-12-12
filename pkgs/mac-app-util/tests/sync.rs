use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::Path;
use std::process::{Command, Output};

use plist::{Dictionary, Value};
use tempfile::tempdir;

fn app(root: &Path, name: &str) {
    let contents = root.join(name).join("Contents");
    fs::create_dir_all(contents.join("Resources")).unwrap();
    let mut info = Dictionary::new();
    info.insert(
        "CFBundleIdentifier".into(),
        Value::String("org.example.app".into()),
    );
    info.insert(
        "CFBundleExecutable".into(),
        Value::String("original".into()),
    );
    info.insert("CFBundleIconFile".into(), Value::String("App.icns".into()));
    Value::Dictionary(info)
        .to_file_binary(contents.join("Info.plist"))
        .unwrap();
    fs::write(contents.join("Resources/App.icns"), b"icon").unwrap();
}

fn legacy_applet(root: &Path, name: &str) {
    app(root, name);
    let contents = root.join(name).join("Contents");
    let path = contents.join("Info.plist");
    let mut info = Value::from_file(&path).unwrap().into_dictionary().unwrap();
    info.insert("CFBundleExecutable".into(), Value::String("applet".into()));
    Value::Dictionary(info).to_file_xml(path).unwrap();
    fs::create_dir(contents.join("Resources/Scripts")).unwrap();
    fs::write(
        contents.join("Resources/Scripts/main.scpt"),
        b"old launcher",
    )
    .unwrap();
}

fn sync(home: &Path, source: &Path, destination: &Path, dockutil: &Path) -> Output {
    Command::new(env!("CARGO_BIN_EXE_mac-app-util"))
        .arg("sync-trampolines")
        .args([source, destination, dockutil])
        .env("HOME", home)
        .output()
        .unwrap()
}

fn check(output: Output) {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn sync_replaces_linked_apps_without_deleting_unmanaged_apps() {
    let tmp = tempdir().unwrap();
    let home = tmp.path();
    let generation = home.join("generation");
    let source = home.join("Linked Apps");
    let destination = home.join("Trampolines");
    let dockutil = home.join("unused-dockutil");
    app(&generation, "KDE/App With Spaces.app");
    app(&generation, "Removed.app");
    symlink(&generation, &source).unwrap();
    app(&destination, "Unmanaged.app");
    check(sync(home, &source, &destination, &dockutil));

    let wrapper = destination.join("App With Spaces.app/Contents");
    let info = Value::from_file(wrapper.join("Info.plist"))
        .unwrap()
        .into_dictionary()
        .unwrap();
    assert_eq!(info["CFBundleExecutable"].as_string(), Some("launch-app"));
    assert_eq!(
        info["CFBundleIdentifier"].as_string(),
        Some("org.example.app")
    );
    assert_eq!(
        fs::read(wrapper.join("Resources/App.icns")).unwrap(),
        b"icon"
    );
    assert_eq!(
        fs::read_to_string(wrapper.join("Resources/nix-home-launch-target")).unwrap(),
        source.join("KDE/App With Spaces.app").to_str().unwrap()
    );

    // A collision must fail before any prior launchers are pruned or changed.
    app(&generation, "Unmanaged.app");
    fs::remove_dir_all(generation.join("Removed.app")).unwrap();
    assert!(
        !sync(home, &source, &destination, &dockutil)
            .status
            .success()
    );
    assert!(destination.join("Removed.app").is_dir());
    fs::remove_dir_all(generation.join("Unmanaged.app")).unwrap();
    fs::write(
        generation.join("KDE/App With Spaces.app/Contents/Resources/App.icns"),
        b"new icon",
    )
    .unwrap();
    check(sync(home, &source, &destination, &dockutil));
    assert_eq!(
        fs::read(wrapper.join("Resources/App.icns")).unwrap(),
        b"new icon"
    );
    assert!(!destination.join("Removed.app").exists());
    assert!(
        destination
            .join("Unmanaged.app/Contents/Info.plist")
            .is_file()
    );
}

#[test]
fn sync_automatically_backs_up_previous_app_layout_once() {
    let tmp = tempdir().unwrap();
    let home = tmp.path();
    let generation = home.join("generation");
    let source = home.join("Linked Apps");
    let applications = home.join("Applications");
    let destination = applications.join("Home Manager Trampolines");
    let copied = applications.join("Home Manager Apps");
    let dockutil = home.join("unused-dockutil");
    app(&generation, "App.app");
    app(&copied, "App.app");
    legacy_applet(&destination, "App.app");
    legacy_applet(&destination, "Uninstalled.app");
    app(&destination, "Unmanaged.app");
    symlink(&generation, &source).unwrap();

    check(sync(home, &source, &destination, &dockutil));
    check(sync(home, &source, &destination, &dockutil));
    assert!(!copied.exists());
    assert!(!destination.join("Uninstalled.app").exists());
    assert!(destination.join("Unmanaged.app").is_dir());
    assert!(
        destination
            .join("App.app/Contents/MacOS/launch-app")
            .is_file()
    );
    let backups: Vec<_> = fs::read_dir(&applications)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| {
            path.file_name()
                .unwrap()
                .as_encoded_bytes()
                .starts_with(b".nix-home-app-backup-")
        })
        .collect();
    assert_eq!(backups.len(), 1);
    for name in ["App.app", "Uninstalled.app"] {
        assert_eq!(
            fs::read(
                backups[0]
                    .join(name)
                    .join("Contents/Resources/Scripts/main.scpt")
            )
            .unwrap(),
            b"old launcher"
        );
    }
    assert_eq!(
        fs::read(backups[0].join("Home Manager Apps/App.app/Contents/Resources/App.icns")).unwrap(),
        b"icon"
    );
}

#[test]
fn only_matching_store_backed_and_previously_copied_dock_pins_are_retargeted() {
    let tmp = tempdir().unwrap();
    let home = tmp.path();
    let generation = home.join("generation");
    let source = home.join("linked");
    let destination = home.join("trampolines");
    for name in [
        "App With Spaces.app",
        "Copied.app",
        "Native.app",
        "Recent.app",
    ] {
        app(&generation, name);
    }
    symlink(&generation, &source).unwrap();
    let preferences = home.join("Library/Preferences");
    fs::create_dir_all(&preferences).unwrap();
    let dock_plist = preferences.join("com.apple.dock.plist");
    fs::write(&dock_plist, "").unwrap();
    let dockutil = home.join("dockutil");
    fs::write(&dockutil, r#"#!/bin/sh
if [ "$1" = --list ]; then
    printf 'App With Spaces\tfile:///nix/store/old/Applications/App%%20With%%20Spaces.app/\tpersistentApps\n'
    printf 'Custom Label\tfile://%s/Applications/Home%%20Manager%%20Apps/Copied.app/\tpersistentApps\n' "$HOME"
    printf 'Recent\tfile:///nix/store/old/Applications/Recent.app/\trecentApps\n'
    printf 'Native\tfile:///Applications/Native.app/\tpersistentApps\n'
    printf 'Unrelated\tfile:///nix/store/old/Applications/Unrelated.app/\tpersistentApps\n'
else
    printf '%s\n' "$@" >> "$HOME/dock-changes"
fi
"#).unwrap();
    fs::set_permissions(&dockutil, fs::Permissions::from_mode(0o755)).unwrap();
    check(sync(home, &source, &destination, &dockutil));
    let changes = fs::read_to_string(home.join("dock-changes")).unwrap();
    assert_eq!(
        changes.lines().collect::<Vec<_>>(),
        [
            "--add",
            destination.join("App With Spaces.app").to_str().unwrap(),
            "--replacing",
            "App With Spaces",
            "--label",
            "App With Spaces",
            dock_plist.to_str().unwrap(),
            "--add",
            destination.join("Copied.app").to_str().unwrap(),
            "--replacing",
            "Custom Label",
            "--label",
            "Custom Label",
            dock_plist.to_str().unwrap()
        ]
    );
}
