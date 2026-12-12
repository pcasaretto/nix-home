use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::error::Error;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{self, Path, PathBuf};
use std::process::{Command, ExitCode};

use plist::{Dictionary, Value};

type Result<T, E = Box<dyn Error>> = std::result::Result<T, E>;

const LAUNCHER: &str = "launch-app";
const TARGET: &str = "Contents/Resources/nix-home-launch-target";

fn is_app(path: &Path) -> bool {
    path.extension() == Some(OsStr::new("app"))
}

fn collect_apps(source: &Path) -> Result<BTreeMap<OsString, PathBuf>> {
    let mut apps = BTreeMap::new();
    for entry in fs::read_dir(source)? {
        let path = entry?.path();
        if is_app(&path) {
            insert_app(&mut apps, path)?;
        } else if path.is_dir() {
            for child in fs::read_dir(path)? {
                let child = child?.path();
                if is_app(&child) {
                    insert_app(&mut apps, child)?;
                }
            }
        }
    }
    Ok(apps)
}

fn insert_app(apps: &mut BTreeMap<OsString, PathBuf>, path: PathBuf) -> Result<()> {
    if !path.join("Contents/Info.plist").try_exists()? {
        return Ok(());
    }
    if let Some(previous) = apps.insert(path.file_name().unwrap().to_owned(), path.clone()) {
        return Err(format!(
            "duplicate app name: {} and {}",
            previous.display(),
            path.display()
        )
        .into());
    }
    Ok(())
}

fn make_launcher(app: &Path, wrapper: &Path, executable: &Path) -> Result<()> {
    fs::create_dir(wrapper)?;
    let contents = wrapper.join("Contents");
    let macos = contents.join("MacOS");
    let resources = contents.join("Resources");
    fs::create_dir_all(&macos)?;
    fs::create_dir(&resources)?;
    fs::copy(executable, macos.join(LAUNCHER))?;
    fs::write(wrapper.join(TARGET), app.as_os_str().as_bytes())?;

    let mut source = match Value::from_file(app.join("Contents/Info.plist"))? {
        Value::Dictionary(dict) => dict,
        _ => return Err(format!("{}: Info.plist is not a dictionary", app.display()).into()),
    };
    let mut info = Dictionary::new();
    for key in [
        "CFBundleDevelopmentRegion",
        "CFBundleDisplayName",
        "CFBundleIconFile",
        "CFBundleIdentifier",
        "CFBundleName",
        "CFBundleShortVersionString",
        "CFBundleVersion",
    ] {
        if let Some(value) = source.remove(key) {
            info.insert(key.to_owned(), value);
        }
    }
    for (key, value) in [
        ("CFBundleExecutable", LAUNCHER),
        ("CFBundlePackageType", "APPL"),
        ("CFBundleInfoDictionaryVersion", "6.0"),
    ] {
        info.insert(key.to_owned(), Value::String(value.to_owned()));
    }
    if !info.contains_key("CFBundleName") {
        info.insert(
            "CFBundleName".to_owned(),
            Value::String(app.file_stem().unwrap().to_string_lossy().into_owned()),
        );
    }
    let source_resources = app.join("Contents/Resources");
    if source_resources.try_exists()? {
        for entry in fs::read_dir(source_resources)? {
            let entry = entry?;
            if Path::new(&entry.file_name()).extension() == Some(OsStr::new("icns")) {
                fs::copy(entry.path(), resources.join(entry.file_name()))?;
            }
        }
    }
    Value::Dictionary(info).to_file_xml(contents.join("Info.plist"))?;
    Ok(())
}

fn managed(wrapper: &Path) -> bool {
    fs::symlink_metadata(wrapper).is_ok_and(|m| m.is_dir())
        && fs::symlink_metadata(wrapper.join(TARGET)).is_ok_and(|m| m.is_file())
}

fn legacy_applet(wrapper: &Path) -> bool {
    fs::symlink_metadata(wrapper).is_ok_and(|m| m.is_dir())
        && !managed(wrapper)
        && wrapper
            .join("Contents/Resources/Scripts/main.scpt")
            .is_file()
        && Value::from_file(wrapper.join("Contents/Info.plist"))
            .ok()
            .and_then(Value::into_dictionary)
            .and_then(|info| {
                info.get("CFBundleExecutable")
                    .map(|value| value.as_string() == Some("applet"))
            })
            .unwrap_or(false)
}

struct Backups<'a> {
    parent: &'a Path,
    directory: Option<PathBuf>,
}

impl Backups<'_> {
    fn archive(&mut self, path: &Path) -> Result<()> {
        let name = path.file_name().ok_or("backup source has no file name")?;
        let directory = match &self.directory {
            Some(directory) => directory,
            None => {
                let directory = tempfile::Builder::new()
                    .prefix(".nix-home-app-backup-")
                    .tempdir_in(self.parent)?;
                fs::rename(path, directory.path().join(name))?;
                let saved = directory.keep();
                eprintln!(
                    "mac-app-util: backed up {} in {}",
                    path.display(),
                    saved.display()
                );
                self.directory = Some(saved);
                return Ok(());
            }
        };
        fs::rename(path, directory.join(name))?;
        eprintln!(
            "mac-app-util: backed up {} in {}",
            path.display(),
            directory.display()
        );
        Ok(())
    }
}

fn sync(
    source: &Path,
    destination: &Path,
    executable: &Path,
    backups: &mut Backups<'_>,
) -> Result<BTreeMap<OsString, PathBuf>> {
    // Native app copies need no trampoline. Only Home Manager's linked bundles do.
    if !fs::symlink_metadata(source)?.is_symlink() {
        return Err(format!("{} is not a linked application directory", source.display()).into());
    }
    let apps = collect_apps(source)?;
    fs::create_dir_all(destination)?;
    if fs::symlink_metadata(destination)?.is_symlink() {
        return Err(format!("{} is a symlink", destination.display()).into());
    }
    let mut legacy = BTreeSet::new();
    for entry in fs::read_dir(destination)? {
        let entry = entry?;
        let path = entry.path();
        if is_app(&path) && legacy_applet(&path) {
            legacy.insert(entry.file_name());
        }
    }
    let workspace = tempfile::tempdir_in(destination)?;
    let staged = workspace.path().join("new");
    let backup = workspace.path().join("old");
    fs::create_dir(&staged)?;
    for (name, app) in &apps {
        let wrapper = destination.join(name);
        match fs::symlink_metadata(&wrapper) {
            Ok(_) if !managed(&wrapper) && !legacy.contains(name) => {
                return Err(format!(
                    "{} already exists and is not managed; move it aside first",
                    wrapper.display()
                )
                .into());
            }
            Ok(_) => {}
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(err.into()),
        }
        make_launcher(app, &staged.join(name), executable)
            .map_err(|err| format!("{}: {err}", app.display()))?;
    }
    for name in legacy {
        backups.archive(&destination.join(name))?;
    }
    for name in apps.keys() {
        let wrapper = destination.join(name);
        let replacing = managed(&wrapper);
        if replacing {
            fs::rename(&wrapper, &backup)?;
        }
        if let Err(err) = fs::rename(staged.join(name), &wrapper) {
            if replacing && let Err(restore) = fs::rename(&backup, &wrapper) {
                let saved = workspace.keep();
                return Err(format!(
                    "{}: {err}; restoring failed: {restore}; backup at {}/old",
                    wrapper.display(),
                    saved.display()
                )
                .into());
            }
            return Err(err.into());
        }
        if replacing {
            fs::remove_dir_all(&backup)?;
        }
    }
    for entry in fs::read_dir(destination)? {
        let entry = entry?;
        let wrapper = entry.path();
        if is_app(&wrapper) && managed(&wrapper) && !apps.contains_key(&entry.file_name()) {
            fs::remove_dir_all(wrapper)?;
        }
    }
    workspace.close()?;
    Ok(apps)
}

fn dock_path(value: &str) -> Option<OsString> {
    let Some(url_path) = value.strip_prefix("file://") else {
        return value.starts_with('/').then(|| OsString::from(value));
    };
    if !url_path.starts_with('/') {
        return None;
    }
    let mut decoded = Vec::with_capacity(url_path.len());
    let mut bytes = url_path.bytes();
    while let Some(byte) = bytes.next() {
        if byte == b'%' {
            let high = char::from(bytes.next()?).to_digit(16)?;
            let low = char::from(bytes.next()?).to_digit(16)?;
            decoded.push((high * 16 + low) as u8);
        } else {
            decoded.push(byte);
        }
    }
    Some(OsString::from_vec(decoded))
}

fn sync_dock(
    dockutil: &Path,
    destination: &Path,
    apps: &BTreeMap<OsString, PathBuf>,
    home: &Path,
    copied_apps: &Path,
) -> Result<()> {
    let dock_plist = home.join("Library/Preferences/com.apple.dock.plist");
    if apps.is_empty() || !dock_plist.try_exists()? {
        return Ok(());
    }
    let listing = Command::new(dockutil)
        .arg("--list")
        .arg(&dock_plist)
        .output()?;
    if !listing.status.success() {
        return Err(format!(
            "dockutil --list: {}",
            String::from_utf8_lossy(&listing.stderr).trim()
        )
        .into());
    }
    let listing = String::from_utf8(listing.stdout)?;
    for line in listing.lines() {
        let mut fields = line.split('\t');
        let (Some(label), Some(path), Some("persistentApps")) =
            (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        let Some(path) = dock_path(path) else {
            continue;
        };
        let path = Path::new(&path);
        if !path.starts_with("/nix/store") && !path.starts_with(copied_apps) {
            continue;
        }
        if let Some(name) = path.file_name().filter(|name| apps.contains_key(*name)) {
            let status = Command::new(dockutil)
                .arg("--add")
                .arg(destination.join(name))
                .args(["--replacing", label, "--label", label])
                .arg(&dock_plist)
                .status()?;
            if !status.success() {
                return Err(format!("dockutil could not replace {label}: {status}").into());
            }
        }
    }
    Ok(())
}

fn run() -> Result<()> {
    let executable = env::current_exe()?;
    if executable.file_name() == Some(OsStr::new(LAUNCHER)) {
        let bundle = executable
            .ancestors()
            .nth(3)
            .ok_or("launcher is outside its application bundle")?;
        let target = OsString::from_vec(fs::read(bundle.join(TARGET))?);
        let status = Command::new("/usr/bin/open").arg(target).status()?;
        return if status.success() {
            Ok(())
        } else {
            Err(format!("open exited with {status}").into())
        };
    }

    let mut args = env::args_os().skip(1);
    match (
        args.next(),
        args.next(),
        args.next(),
        args.next(),
        args.next(),
    ) {
        (Some(command), Some(source), Some(destination), Some(dockutil), None)
            if command == "sync-trampolines" =>
        {
            let source = path::absolute(source)?;
            let destination = path::absolute(destination)?;
            let home = PathBuf::from(env::var_os("HOME").ok_or("HOME is not set")?);
            let copied_apps = home.join("Applications/Home Manager Apps");
            let mut backups = Backups {
                parent: destination
                    .parent()
                    .ok_or("trampoline directory has no parent")?,
                directory: None,
            };
            let apps = sync(&source, &destination, &executable, &mut backups)?;
            sync_dock(
                Path::new(&dockutil),
                &destination,
                &apps,
                &home,
                &copied_apps,
            )?;
            match fs::symlink_metadata(&copied_apps) {
                Ok(metadata) if metadata.is_dir() => backups.archive(&copied_apps),
                Ok(_) => Ok(()),
                Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
                Err(err) => Err(err.into()),
            }
        }
        _ => Err("usage: mac-app-util sync-trampolines SOURCE DESTINATION DOCKUTIL".into()),
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("mac-app-util: {err}");
            ExitCode::FAILURE
        }
    }
}
