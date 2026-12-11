use anyhow::{Context, Result, bail, ensure};
use subtitle_manager::{
    config,
    control::{self, Request},
};

const USAGE: &str = "Usage: subs explain SELECTOR\n       subs search SELECTOR [--episode S01E01] [--translate]\nSELECTOR: exact title, sonarr:SERIES_ID or radarr:MOVIE_ID";

fn episode(input: &str) -> Result<(u32, u32)> {
    let input = input.to_ascii_uppercase();
    let (season, number) = input
        .strip_prefix('S')
        .and_then(|s| s.split_once('E'))
        .context("episode must use S01E01 format")?;
    ensure!(
        !season.is_empty()
            && season.bytes().all(|b| b.is_ascii_digit())
            && !number.is_empty()
            && number.bytes().all(|b| b.is_ascii_digit()),
        "episode must use S01E01 format"
    );
    let episode = number.parse()?;
    ensure!(episode > 0, "episode number must be positive");
    Ok((season.parse()?, episode))
}

fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let command = args.next().context(USAGE)?;
    if command == "--help" || command == "-h" {
        println!("{USAGE}");
        return Ok(());
    }
    let selector = args.next().context(USAGE)?;
    ensure!(!selector.trim().is_empty(), "title or typed ID is required");
    let request = match command.as_str() {
        "explain" if args.next().is_none() => Request::Explain { selector },
        "search" => {
            let mut coordinates = None;
            let mut translate = false;
            while let Some(flag) = args.next() {
                match flag.as_str() {
                    "--translate" if !translate => translate = true,
                    "--episode" if coordinates.is_none() => {
                        coordinates = Some(episode(&args.next().context(USAGE)?)?)
                    }
                    _ => bail!("{USAGE}"),
                }
            }
            Request::Search {
                selector,
                episode: coordinates,
                translate,
            }
        }
        _ => bail!("{USAGE}"),
    };
    for line in control::call(&config::socket(), &request)? {
        println!("{line}");
    }
    Ok(())
}
