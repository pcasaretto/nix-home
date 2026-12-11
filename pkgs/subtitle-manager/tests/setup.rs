use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::net::UnixListener,
    process::Command,
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};
use tempfile::tempdir;
use tiny_http::{Method, Response, Server};

#[derive(Default)]
struct State {
    notifications: Vec<Value>,
    writes: Vec<(String, Value)>,
}

#[test]
fn setup_reconciles_only_its_notification_and_skips_clean_repeat() {
    let dir = tempdir().unwrap();
    let socket_path = dir.path().join("control.sock");
    let listener = UnixListener::bind(&socket_path).unwrap();
    let ping_thread = thread::spawn(move || {
        for stream in listener.incoming().take(3) {
            let mut stream = stream.unwrap();
            let mut line = String::new();
            BufReader::new(stream.try_clone().unwrap())
                .read_line(&mut line)
                .unwrap();
            assert!(line.contains("ping"));
            stream.write_all(b"{\"Ok\":[\"pong\"]}\n").unwrap();
        }
    });

    let server = Server::http("127.0.0.1:0").unwrap();
    let base = format!("http://{}", server.server_addr());
    let state = Arc::new(Mutex::new(State {
        notifications: vec![
            json!({"id":9,"name":"Telegram","implementation":"Telegram","fields":[],"tags":[],"onDownload":true}),
        ],
        writes: vec![],
    }));
    let server_state = state.clone();
    let http_thread = thread::spawn(move || {
        for _ in 0..11 {
            let mut req = server
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .expect("expected Arr request");
            let method = req.method().clone();
            let path = req.url().to_owned();
            let mut body = String::new();
            req.as_reader().read_to_string(&mut body).unwrap();
            let response = match (&method, path.as_str()) {
                (Method::Get, "/api/v3/system/status") => Response::from_string("{}").with_status_code(200),
                (Method::Get, "/api/v3/notification/schema") => Response::from_string(json!([
                    {"implementation":"CustomScript","name":"Custom Script","fields":[{"name":"path","value":""},{"name":"arguments","value":""}],"tags":[],"onDownload":false,"onUpgrade":false,"onGrab":false,"onImportComplete":false,"onSeriesDelete":false}
                ]).to_string()).with_status_code(200),
                (Method::Get, "/api/v3/notification") => Response::from_string(serde_json::to_string(&server_state.lock().unwrap().notifications).unwrap()).with_status_code(200),
                (Method::Post, "/api/v3/notification") => {
                    let value: Value=serde_json::from_str(&body).unwrap();
                    let mut s=server_state.lock().unwrap(); s.writes.push(("POST".into(),value.clone())); let mut stored=value; stored["id"]=json!(12); s.notifications.push(stored);
                    Response::from_string(r#"{"id":12}"#).with_status_code(201)
                },
                (Method::Put, "/api/v3/notification/12") => {
                    let value: Value=serde_json::from_str(&body).unwrap();
                    let mut s=server_state.lock().unwrap(); s.writes.push(("PUT".into(),value.clone()));
                    let row=s.notifications.iter_mut().find(|n|n["id"]==12).unwrap(); *row=value;
                    Response::from_string(r#"{"id":12}"#).with_status_code(200)
                },
                _ => Response::from_string(format!("unexpected {method:?} {path}")).with_status_code(404),
            };
            req.respond(response).unwrap();
        }
    });

    let credentials = dir.path().join("credentials");
    fs::create_dir(&credentials).unwrap();
    fs::write(credentials.join("sonarr-api-key"), "fixture-key").unwrap();
    let hook = dir.path().join("subs-arr-hook");
    let binary = env!("CARGO_BIN_EXE_subs-arr-setup");
    let run = || {
        Command::new(binary)
            .args(["sonarr", hook.to_str().unwrap()])
            .env("SUBS_SOCKET", &socket_path)
            .env("SUBS_SONARR_URL", &base)
            .env("CREDENTIALS_DIRECTORY", &credentials)
            .output()
            .unwrap()
    };
    let first = run();
    assert!(
        first.status.success(),
        "{}",
        String::from_utf8_lossy(&first.stderr)
    );
    let second = run();
    assert!(
        second.status.success(),
        "{}",
        String::from_utf8_lossy(&second.stderr)
    );
    {
        let mut s = state.lock().unwrap();
        assert_eq!(
            s.writes.iter().map(|x| x.0.as_str()).collect::<Vec<_>>(),
            ["POST"]
        );
        let row = s.notifications.iter_mut().find(|n| n["id"] == 12).unwrap();
        row["onSeriesDelete"] = json!(true);
    }
    let third = run();
    assert!(
        third.status.success(),
        "{}",
        String::from_utf8_lossy(&third.stderr)
    );
    {
        let s = state.lock().unwrap();
        assert_eq!(
            s.writes.iter().map(|x| x.0.as_str()).collect::<Vec<_>>(),
            ["POST", "PUT"]
        );
        let updated = &s.writes[1].1;
        assert_eq!(updated["onDownload"], true);
        assert_eq!(updated["onUpgrade"], true);
        assert_eq!(updated["onSeriesDelete"], false);
        assert!(s.notifications.iter().any(|n| n["name"] == "Telegram"));
        assert_eq!(
            s.notifications
                .iter()
                .find(|n| n["name"] == "Telegram")
                .unwrap()["onDownload"],
            true
        );
    }
    ping_thread.join().unwrap();
    http_thread.join().unwrap();
}
