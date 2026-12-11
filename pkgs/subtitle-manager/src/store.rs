use std::{
    fs,
    os::unix::ffi::{OsStrExt, OsStringExt},
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};

use crate::{
    arr::Kind,
    media::{self, Identity},
    translate,
};

const NOW: &str = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

pub(crate) struct Job {
    pub id: i64,
    pub kind: Kind,
    pub file_id: i64,
    pub scene: Option<String>,
    pub allow_translation: bool,
    pub status: String,
    pub phase: String,
    pub reason: String,
    pub updated_at: String,
    pub notes: Vec<String>,
}

const JOB: &str =
    "id, kind, file_id, scene, allow_translation, status, phase, reason, updated_at, notes";

fn decode<T: serde::de::DeserializeOwned>(row: &Row<'_>, column: usize) -> rusqlite::Result<T> {
    let text: String = row.get(column)?;
    serde_json::from_str(&text).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(
            column,
            rusqlite::types::Type::Text,
            Box::new(err),
        )
    })
}

fn job(row: &Row<'_>) -> rusqlite::Result<Job> {
    Ok(Job {
        id: row.get(0)?,
        kind: row
            .get::<_, String>(1)?
            .parse()
            .map_err(|err: anyhow::Error| {
                rusqlite::Error::FromSqlConversionFailure(
                    1,
                    rusqlite::types::Type::Text,
                    err.into(),
                )
            })?,
        file_id: row.get(2)?,
        scene: row.get(3)?,
        allow_translation: row.get(4)?,
        status: row.get(5)?,
        phase: row.get(6)?,
        reason: row.get(7)?,
        updated_at: row.get(8)?,
        notes: decode(row, 9)?,
    })
}

pub(crate) fn connect(path: &Path) -> Result<Connection> {
    let db = Connection::open(path).context("opening subtitle state")?;
    db.busy_timeout(Duration::from_secs(5))?;
    db.execute_batch("PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL;")?;
    Ok(db)
}

pub(crate) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "PRAGMA journal_mode = WAL;
         CREATE TABLE IF NOT EXISTS jobs (
           id INTEGER PRIMARY KEY, kind TEXT NOT NULL, file_id INTEGER NOT NULL, scene TEXT,
           allow_translation INTEGER NOT NULL, status TEXT NOT NULL, phase TEXT NOT NULL,
           reason TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '[]',
           observed_video_identity TEXT,
           UNIQUE (kind, file_id)
         );
         CREATE INDEX IF NOT EXISTS jobs_queue ON jobs(status, id);
         CREATE TABLE IF NOT EXISTS publications (
           id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id),
           path BLOB NOT NULL, video_identity TEXT NOT NULL,
           sidecar_identity TEXT NOT NULL, provenance TEXT NOT NULL, temporary BLOB
         );
         CREATE INDEX IF NOT EXISTS publications_path ON publications(path);
         CREATE UNIQUE INDEX IF NOT EXISTS publications_pending ON publications(job_id) WHERE temporary IS NOT NULL;",
    )?;
    translate::init(db)?;
    Ok(())
}

pub(crate) fn lookup(db: &Connection, kind: Kind, file_id: i64) -> Result<Option<Job>> {
    Ok(db
        .query_row(
            &format!("SELECT {JOB} FROM jobs WHERE kind=? AND file_id=?"),
            params![kind.to_string(), file_id],
            job,
        )
        .optional()?)
}

pub(crate) fn enqueue(
    db: &Connection,
    kind: Kind,
    file_id: i64,
    scene: Option<&str>,
    translate: bool,
    explicit: bool,
) -> Result<String> {
    ensure!(file_id > 0, "file ID must be positive");
    let (id, effect, allowed) = match lookup(db, kind, file_id)? {
        Some(j) if matches!(j.status.as_str(), "queued" | "processing") => {
            let promotion = translate && !j.allow_translation;
            db.execute(
                "UPDATE jobs SET scene=coalesce(scene, ?), allow_translation=? WHERE id=?",
                params![scene, translate || j.allow_translation, j.id],
            )?;
            (
                j.id,
                if promotion {
                    "already queued; promoted"
                } else {
                    "already queued"
                },
                translate || j.allow_translation,
            )
        }
        Some(j) if explicit && j.status == "unsuccessful" => {
            db.execute(&format!("UPDATE jobs SET status='queued', phase='queued', allow_translation=?, reason='', notes='[]', observed_video_identity=NULL, updated_at={NOW} WHERE id=?"), params![translate, j.id])?;
            (j.id, "queued for retry", translate)
        }
        Some(j) => (j.id, "already processed", j.allow_translation),
        None => {
            db.execute(&format!("INSERT INTO jobs(kind,file_id,scene,allow_translation,status,phase,updated_at) VALUES(?,?,?,?,'queued','queued',{NOW})"), params![kind.to_string(),file_id,scene,translate])?;
            (db.last_insert_rowid(), "queued", translate)
        }
    };
    Ok(format!(
        "job {id}; {kind} file {file_id}: {effect} ({})",
        if allowed {
            "translation permitted"
        } else {
            "providers-only"
        }
    ))
}

pub(crate) fn resume(db: &Connection) -> Result<()> {
    db.execute(&format!("UPDATE jobs SET status='queued', phase='queued after restart', updated_at={NOW} WHERE status='processing'"), [])?;
    Ok(())
}

pub(crate) fn next(db: &mut Connection) -> Result<Option<Job>> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let next = tx
        .query_row(
            &format!("SELECT {JOB} FROM jobs WHERE status='queued' ORDER BY id LIMIT 1"),
            [],
            job,
        )
        .optional()?;
    if let Some(j) = &next {
        tx.execute(&format!("UPDATE jobs SET status='processing', phase='resolving Arr file', updated_at={NOW} WHERE id=?"), [j.id])?;
    }
    tx.commit()?;
    Ok(next)
}

pub(crate) fn observe(db: &Connection, job_id: i64, id: Identity) -> Result<()> {
    let previous: Option<String> = db.query_row(
        "SELECT observed_video_identity FROM jobs WHERE id=?",
        [job_id],
        |r| r.get(0),
    )?;
    if let Some(previous) = previous {
        ensure!(
            id == serde_json::from_str::<Identity>(&previous)?,
            "stale work: video changed since this request started"
        );
    } else {
        db.execute(
            "UPDATE jobs SET observed_video_identity=? WHERE id=?",
            params![serde_json::to_string(&id)?, job_id],
        )?;
    }
    Ok(())
}

pub(crate) fn phase(db: &Connection, id: i64, phase: &str) -> Result<()> {
    db.execute(
        &format!("UPDATE jobs SET phase=?, updated_at={NOW} WHERE id=?"),
        params![phase, id],
    )?;
    Ok(())
}

pub(crate) fn note(db: &Connection, id: i64, text: &str) -> Result<()> {
    db.execute(
        &format!("UPDATE jobs SET notes=json_insert(notes,'$[#]',?), updated_at={NOW} WHERE id=?"),
        params![text, id],
    )?;
    Ok(())
}

pub(crate) fn finish(
    db: &Connection,
    id: i64,
    status: &str,
    phase: &str,
    reason: &str,
) -> Result<()> {
    db.execute(
        &format!("UPDATE jobs SET status=?, phase=?, reason=?, updated_at={NOW} WHERE id=?"),
        params![status, phase, reason, id],
    )?;
    Ok(())
}

pub(crate) fn cover(db: &Connection, id: i64, reason: &str) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    finish(&tx, id, "covered", "coverage", reason)?;
    translate::clear(&tx, id)?;
    tx.commit()?;
    Ok(())
}

/// Join the last permission check and the providers-only terminal decision so promotion can't be lost.
pub(crate) fn start_translation(db: &mut Connection, id: i64) -> Result<bool> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let allowed = tx.query_row(
        "SELECT allow_translation FROM jobs WHERE id=?",
        [id],
        |row| row.get(0),
    )?;
    if allowed {
        phase(&tx, id, "selecting local translation source")?;
    } else {
        finish(
            &tx,
            id,
            "unsuccessful",
            "providers exhausted",
            "no usable provider match; providers-only request",
        )?;
    }
    tx.commit()?;
    Ok(allowed)
}

fn path(row: &Row<'_>, column: usize) -> rusqlite::Result<PathBuf> {
    Ok(std::ffi::OsString::from_vec(row.get(column)?).into())
}

fn regular_identity(path: &Path) -> Result<Option<Identity>> {
    match path.symlink_metadata() {
        Ok(metadata) if metadata.is_file() => Ok(Some(media::identity(path)?)),
        Ok(_) => Ok(None),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e).with_context(|| format!("checking subtitle file {}", path.display())),
    }
}

pub(crate) fn stale(db: &Connection, sidecar: &Path, video: Identity) -> Result<bool> {
    let Some(sidecar_id) = regular_identity(sidecar)? else {
        return Ok(false);
    };
    let mut stmt = db.prepare(
        "SELECT video_identity,sidecar_identity FROM publications WHERE path=? ORDER BY id DESC",
    )?;
    let mut rows = stmt.query([sidecar.as_os_str().as_bytes()])?;
    while let Some(row) = rows.next()? {
        if sidecar_id == decode::<Identity>(row, 1)? {
            return Ok(video != decode::<Identity>(row, 0)?);
        }
    }
    Ok(false)
}

pub(crate) fn stage(
    db: &Connection,
    job_id: i64,
    path: &Path,
    video: Identity,
    temp: &Path,
    sidecar: Identity,
    provenance: &str,
) -> Result<()> {
    db.execute("INSERT INTO publications(job_id,path,video_identity,sidecar_identity,provenance,temporary) VALUES(?,?,?,?,?,?)",
        params![job_id, path.as_os_str().as_bytes(), serde_json::to_string(&video)?, serde_json::to_string(&sidecar)?, provenance, temp.as_os_str().as_bytes()])?;
    Ok(())
}

pub(crate) fn recover(db: &Connection, job_id: Option<i64>) -> Result<bool> {
    let pending = {
        let mut stmt = db.prepare("SELECT id,job_id,path,sidecar_identity,provenance,temporary FROM publications WHERE temporary IS NOT NULL AND (?1 IS NULL OR job_id=?1)")?;
        stmt.query_map([job_id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                path(row, 2)?,
                decode::<Identity>(row, 3)?,
                row.get::<_, String>(4)?,
                path(row, 5)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
    };
    let mut installed = false;
    for (id, job, sidecar, identity, provenance, temp) in pending {
        let published = regular_identity(&sidecar)? == Some(identity);
        let cleanup = regular_identity(&temp)? == Some(identity);
        if cleanup {
            fs::remove_file(&temp).context("removing staged subtitle")?;
        }
        if published || cleanup {
            fs::File::open(sidecar.parent().context("sidecar has no directory")?)?
                .sync_all()
                .context("syncing the subtitle directory")?;
        }
        let tx = db.unchecked_transaction()?;
        if published {
            tx.execute("UPDATE publications SET temporary=NULL WHERE id=?", [id])?;
            finish(
                &tx,
                job,
                "installed",
                "published",
                &format!("{provenance}; {}", sidecar.display()),
            )?;
            translate::clear(&tx, job)?;
            installed = true;
        } else {
            tx.execute("DELETE FROM publications WHERE id=?", [id])?;
        }
        tx.commit()?;
    }
    Ok(installed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recover_commits_visible_sidecar_and_detects_reused_video_path() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = dir.path().join("jobs.sqlite3");
        let video = dir.path().join("Show.mkv");
        let subtitle = dir.path().join("Show.pt-BR.srt");
        let staged = dir.path().join(".staged");
        fs::write(&video, b"old video")?;
        fs::write(&staged, b"1\n00:00:00,000 --> 00:00:01,000\nOla\n")?;
        let original = media::identity(&video)?;
        let db = connect(&state)?;
        init(&db)?;
        enqueue(&db, Kind::Sonarr, 12, None, true, false)?;
        let job = lookup(&db, Kind::Sonarr, 12)?.context("job missing")?;
        stage(
            &db,
            job.id,
            &subtitle,
            original,
            &staged,
            media::identity(&staged)?,
            "provider file 42",
        )?;
        fs::hard_link(&staged, &subtitle)?;
        drop(db); // Interrupted before recording the visible subtitle.
        let db = connect(&state)?;
        assert!(recover(&db, None)?);
        assert!(!staged.exists());
        let job = lookup(&db, Kind::Sonarr, 12)?.context("job missing")?;
        assert_eq!(job.status, "installed");
        assert!(job.reason.contains("provider file 42"));
        assert!(!stale(&db, &subtitle, original)?);
        let upgrade = dir.path().join("upgrade.mkv");
        fs::write(&upgrade, b"new video")?;
        fs::rename(upgrade, &video)?;
        assert!(stale(&db, &subtitle, media::identity(&video)?)?);
        assert!(fs::read_to_string(&subtitle)?.contains("Ola"));
        Ok(())
    }
}
