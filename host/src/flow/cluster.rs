//! Clusters for large repositories (docs/extension.md section 12.6): above 400 source files or 60
//! modules, a folder that holds more than 40 source files is one cluster, checked from the top
//! down; at most 24 clusters by file count (ties by path); every other folder joins one node of
//! smaller folders.
use std::collections::BTreeMap;

pub const FILES_ABOVE: usize = 400;
pub const MODULES_ABOVE: usize = 60;
pub const CLUSTER_FILES_ABOVE: usize = 40;
pub const MAX_CLUSTERS: usize = 24;
/// The ID of the node that holds the smaller folders.
pub const SMALLER: &str = "c:~smaller/";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cluster {
    pub dir: String,
    /// The folders inside it (its own folder first).
    pub folders: Vec<String>,
    pub files: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Clusters {
    pub clusters: Vec<Cluster>,
    /// Folders in the smaller-folders node, by path.
    pub smaller: Vec<String>,
    /// Folder → index of its cluster; folders of the smaller node are absent.
    pub of_folder: BTreeMap<String, usize>,
}

impl Clusters {
    pub fn id(&self, index: usize) -> String {
        cluster_id(&self.clusters[index].dir)
    }

    /// The node a folder belongs to at cluster level.
    pub fn node_of(&self, folder: &str) -> String {
        match self.of_folder.get(folder) {
            Some(i) => self.id(*i),
            None => SMALLER.to_owned(),
        }
    }
}

pub fn cluster_id(dir: &str) -> String {
    if dir.is_empty() {
        "c:/".to_owned()
    } else {
        format!("c:{dir}/")
    }
}

/// Whether a workspace is drawn as clusters.
pub fn clustered(files: usize, modules: usize) -> bool {
    files > FILES_ABOVE || modules > MODULES_ABOVE
}

/// The clusters of `folders` (folder path → its source files).
pub fn compute(folders: &BTreeMap<String, usize>) -> Clusters {
    let inside = |dir: &str, parent: &str| {
        dir.len() > parent.len() + 1
            && dir.starts_with(parent)
            && dir.as_bytes()[parent.len()] == b'/'
    };
    let mut chosen: Vec<Cluster> = Vec::new();
    for dir in folders.keys() {
        if chosen
            .iter()
            .any(|c| !c.dir.is_empty() && inside(dir, &c.dir))
        {
            continue;
        }
        // The root folder holds only the files directly at the root.
        let subtree: Vec<(&String, &usize)> = folders
            .iter()
            .filter(|(d, _)| *d == dir || (!dir.is_empty() && inside(d, dir)))
            .collect();
        let files: usize = subtree.iter().map(|(_, n)| **n).sum();
        if files > CLUSTER_FILES_ABOVE {
            chosen.push(Cluster {
                dir: dir.clone(),
                folders: subtree.iter().map(|(d, _)| (*d).clone()).collect(),
                files,
            });
        }
    }
    chosen.sort_by(|a, b| b.files.cmp(&a.files).then(a.dir.cmp(&b.dir)));
    chosen.truncate(MAX_CLUSTERS);
    chosen.sort_by(|a, b| a.dir.cmp(&b.dir));
    let mut out = Clusters::default();
    for (i, c) in chosen.iter().enumerate() {
        for f in &c.folders {
            out.of_folder.insert(f.clone(), i);
        }
    }
    out.smaller = folders
        .keys()
        .filter(|f| !out.of_folder.contains_key(*f))
        .cloned()
        .collect();
    out.clusters = chosen;
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_above_40_files_from_the_top_down_at_most_24() {
        let mut folders = BTreeMap::new();
        folders.insert("apps/api".to_owned(), 300);
        folders.insert("apps/api/plugins".to_owned(), 50);
        folders.insert("tools".to_owned(), 41);
        folders.insert("docs".to_owned(), 40);
        folders.insert(String::new(), 3);
        for i in 0..30 {
            folders.insert(format!("p/{i:02}"), 100 + i);
        }
        let c = compute(&folders);
        assert_eq!(c.clusters.len(), 24);
        // The 24 largest: apps/api (350 with its subfolder) and the 23 largest p/ folders.
        assert!(
            c.clusters
                .iter()
                .any(|x| x.dir == "apps/api" && x.files == 350)
        );
        assert!(!c.clusters.iter().any(|x| x.dir == "apps/api/plugins"));
        assert_eq!(c.node_of("apps/api/plugins"), "c:apps/api/");
        assert!(!c.clusters.iter().any(|x| x.dir == "tools"));
        assert!(c.smaller.contains(&"tools".to_owned()));
        assert!(c.smaller.contains(&"docs".to_owned()));
        assert!(c.smaller.contains(&String::new()));
        assert!(c.smaller.contains(&"p/00".to_owned()));
        assert_eq!(c.node_of("docs"), SMALLER);
        assert!(clustered(401, 0) && clustered(10, 61) && !clustered(400, 60));
    }
}
