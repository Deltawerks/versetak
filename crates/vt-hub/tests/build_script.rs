//! Which hub configuration the build script picks.

#[allow(dead_code)]
#[path = "../build.rs"]
mod build;

#[test]
fn the_example_stands_in_for_a_missing_hub_json() {
    let dir = tempfile::tempdir().unwrap();
    let example = dir.path().join("hub.example.json");
    std::fs::write(&example, "{}").unwrap();
    assert_eq!(build::choose(dir.path()), example);

    let own = dir.path().join("hub.json");
    std::fs::write(&own, "{}").unwrap();
    assert_eq!(build::choose(dir.path()), own);
}
