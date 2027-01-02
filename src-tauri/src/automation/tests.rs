use super::*;
use futures_util::{SinkExt, StreamExt};

#[tokio::test]
async fn local_peer_identity_and_length_framing() {
    let server = pipe::bind(true).unwrap();
    assert!(pipe::bind(true).is_err());
    let mut client = wire(pipe::connect().unwrap());
    assert_eq!(pipe::accept(&server).await.unwrap(), std::process::id());
    let mut host = wire(server);
    client.send(vec![1, 2, 3].into()).await.unwrap();
    assert_eq!(&host.next().await.unwrap().unwrap()[..], &[1, 2, 3]);
    // Reuse this listener so tests never compete for the first pipe instance.
    let (_tx, rx) = mpsc::channel(1);
    let channel = Channel::new(|_| panic!("version mismatch reached the UI"));
    client
        .send(serde_json::to_vec(&json!({"api":"0.9"})).unwrap().into())
        .await
        .unwrap();
    session::run(host.into_inner(), std::process::id(), "qa", &channel, rx)
        .await
        .unwrap();
    assert!(tokio::time::timeout(Duration::from_secs(2), client.next())
        .await
        .unwrap()
        .is_none());
    let (left, _right) = tokio::io::duplex(1024);
    assert!(wire(left).send(vec![0; MAX + 1].into()).await.is_err());
}

#[test]
fn discovery_and_validation_use_the_same_scopes() {
    assert_eq!(
        catalog::discovery(&[])["tools"].as_array().unwrap().len(),
        1
    );
    let scopes: Vec<_> = catalog::SCOPES.iter().map(|s| s.to_string()).collect();
    let tool = |name| catalog::TOOLS.iter().find(|t| t.name == name).unwrap();
    assert_eq!(catalog::TOOLS.len(), 31);
    let discovery = catalog::discovery(&scopes);
    let public = discovery["tools"].as_array().unwrap();
    assert_eq!(public.len(), 31);
    assert_eq!(scopes.len(), 11);
    assert!(!scopes.iter().any(|s| s.starts_with("plugins.")));
    assert!(public
        .iter()
        .all(|t| !t["name"].as_str().unwrap().contains("plugin")));
    assert!(public.iter().any(|t| t["name"] == "set_theme"));
    assert!(public.iter().any(|t| t["name"] == "list_themes"));
    for t in catalog::TOOLS {
        let schema = t.schema(&scopes);
        assert_eq!(schema["additionalProperties"], false);
        assert_eq!(
            schema["properties"].get("operationKey").is_some(),
            t.write || t.name == "get_operation"
        );
        assert!(!t.valid(&json!({"path":"hidden"}), &scopes));
    }
    let key = id();
    let create = json!({"title":"playlist","trackIds":[id()],"operationKey":key});
    assert!(tool("create_playlist").valid(&create, &scopes));
    assert!(!tool("create_playlist").valid(
        &create,
        &["playlists.read".into(), "playlists.write".into()]
    ));
    for value in [json!(-1), json!(1.5), json!(101), json!("20")] {
        assert!(!tool("set_volume").valid(&json!({"percent":value,"operationKey":key}), &scopes));
    }
    assert!(!tool("set_theme").valid(
        &json!({"themeId":id(),"operationKey":key,"expectedRevision":id(),"pluginId":id()}),
        &scopes
    ));
    assert!(!tool("set_effect").valid(
        &json!({"mode":"auto","effectId":id(),"operationKey":key}),
        &scopes
    ));
}
