//! Layers and order in flow order (docs/extension.md section 12.6): the graph shown is condensed
//! into its strongly connected components; a component's layer is the longest path from an entry
//! point to it; components no entry reaches go under the last layer; within a layer, nodes follow
//! the barycenter of their neighbours (two passes down and up), ties by path. The result depends
//! only on the graph, never on the order the nodes or edges are given in.
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Layout {
    pub layers: BTreeMap<String, usize>,
    /// Every node, layer by layer, in its place within the layer.
    pub order: Vec<String>,
    /// Components of more than one node: "These modules import each other".
    pub cycles: Vec<Vec<String>>,
    /// Nodes no entry point reaches.
    pub unreached: BTreeSet<String>,
}

/// Tarjan's algorithm without recursion. Components come out in reverse topological order.
fn components(n: usize, adj: &[Vec<usize>]) -> Vec<usize> {
    let mut index = vec![usize::MAX; n];
    let mut low = vec![0; n];
    let mut on_stack = vec![false; n];
    let mut stack = Vec::new();
    let mut comp = vec![usize::MAX; n];
    let mut next = 0;
    let mut count = 0;
    for start in 0..n {
        if index[start] != usize::MAX {
            continue;
        }
        let mut work: Vec<(usize, usize)> = vec![(start, 0)];
        index[start] = next;
        low[start] = next;
        next += 1;
        stack.push(start);
        on_stack[start] = true;
        while let Some(&mut (v, ref mut i)) = work.last_mut() {
            if *i < adj[v].len() {
                let w = adj[v][*i];
                *i += 1;
                if index[w] == usize::MAX {
                    index[w] = next;
                    low[w] = next;
                    next += 1;
                    stack.push(w);
                    on_stack[w] = true;
                    work.push((w, 0));
                } else if on_stack[w] {
                    low[v] = low[v].min(index[w]);
                }
            } else {
                work.pop();
                if let Some(&(parent, _)) = work.last() {
                    low[parent] = low[parent].min(low[v]);
                }
                if low[v] == index[v] {
                    while let Some(w) = stack.pop() {
                        on_stack[w] = false;
                        comp[w] = count;
                        if w == v {
                            break;
                        }
                    }
                    count += 1;
                }
            }
        }
    }
    comp
}

/// Lays out `nodes` with `edges` (`from` uses `to`) from the `entries`.
pub fn layout(nodes: &[String], edges: &[(String, String)], entries: &BTreeSet<String>) -> Layout {
    let names: Vec<String> = nodes
        .iter()
        .cloned()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let n = names.len();
    if n == 0 {
        return Layout::default();
    }
    let at: BTreeMap<&str, usize> = names
        .iter()
        .enumerate()
        .map(|(i, s)| (s.as_str(), i))
        .collect();
    let mut adj: Vec<BTreeSet<usize>> = vec![BTreeSet::new(); n];
    for (from, to) in edges {
        if let (Some(&a), Some(&b)) = (at.get(from.as_str()), at.get(to.as_str()))
            && a != b
        {
            adj[a].insert(b);
        }
    }
    let adj: Vec<Vec<usize>> = adj.into_iter().map(|s| s.into_iter().collect()).collect();
    let comp_of = components(n, &adj);
    let comps = comp_of.iter().copied().max().map_or(0, |m| m + 1);
    let mut members: Vec<Vec<usize>> = vec![Vec::new(); comps];
    for (v, c) in comp_of.iter().enumerate() {
        members[*c].push(v);
    }
    // A component's key is its smallest member (by path), for every tie.
    let key: Vec<usize> = members.iter().map(|m| m[0]).collect();
    let mut succ: Vec<BTreeSet<usize>> = vec![BTreeSet::new(); comps];
    let mut pred: Vec<BTreeSet<usize>> = vec![BTreeSet::new(); comps];
    for (v, outs) in adj.iter().enumerate() {
        for w in outs {
            let (a, b) = (comp_of[v], comp_of[*w]);
            if a != b {
                succ[a].insert(b);
                pred[b].insert(a);
            }
        }
    }
    // Topological order, ties by key.
    let mut indegree: Vec<usize> = pred.iter().map(BTreeSet::len).collect();
    let mut ready: BTreeSet<(usize, usize)> = (0..comps)
        .filter(|c| indegree[*c] == 0)
        .map(|c| (key[c], c))
        .collect();
    let mut topo = Vec::with_capacity(comps);
    while let Some((_, c)) = ready.pop_first() {
        topo.push(c);
        for s in &succ[c] {
            indegree[*s] -= 1;
            if indegree[*s] == 0 {
                ready.insert((key[*s], *s));
            }
        }
    }
    // Longest path from any entry.
    let mut dist: Vec<Option<usize>> = vec![None; comps];
    for (v, name) in names.iter().enumerate() {
        if entries.contains(name) {
            dist[comp_of[v]] = Some(0);
        }
    }
    for &c in &topo {
        if let Some(d) = dist[c] {
            for s in &succ[c] {
                dist[*s] = Some(dist[*s].map_or(d + 1, |x| x.max(d + 1)));
            }
        }
    }
    let base = dist.iter().flatten().max().map_or(0, |m| m + 1);
    // Components no entry reaches: under the last layer, layered among themselves.
    let mut rest: Vec<Option<usize>> = vec![None; comps];
    for &c in &topo {
        if dist[c].is_some() {
            continue;
        }
        let d = pred[c]
            .iter()
            .filter(|p| dist[**p].is_none())
            .filter_map(|p| rest[*p])
            .map(|x| x + 1)
            .max()
            .unwrap_or(0);
        rest[c] = Some(d);
    }
    let layer_of: Vec<usize> = (0..comps)
        .map(|c| dist[c].unwrap_or_else(|| base + rest[c].unwrap_or(0)))
        .collect();
    let max_layer = layer_of.iter().copied().max().unwrap_or(0);
    let mut by_layer: Vec<Vec<usize>> = vec![Vec::new(); max_layer + 1];
    for c in 0..comps {
        by_layer[layer_of[c]].push(c);
    }
    for row in &mut by_layer {
        row.sort_by_key(|c| key[*c]);
    }
    let mut pos: Vec<usize> = vec![0; comps];
    let place = |row: &[usize], pos: &mut Vec<usize>| {
        for (i, c) in row.iter().enumerate() {
            pos[*c] = i;
        }
    };
    for row in &by_layer {
        place(row, &mut pos);
    }
    let sweep = |row: &mut Vec<usize>,
                 pos: &mut Vec<usize>,
                 neighbours: &[BTreeSet<usize>],
                 above: bool| {
        let mut keyed: Vec<(f64, usize, usize)> = row
            .iter()
            .map(|c| {
                let ns: Vec<usize> = neighbours[*c]
                    .iter()
                    .filter(|o| {
                        if above {
                            layer_of[**o] < layer_of[*c]
                        } else {
                            layer_of[**o] > layer_of[*c]
                        }
                    })
                    .map(|o| pos[*o])
                    .collect();
                let bary = if ns.is_empty() {
                    pos[*c] as f64
                } else {
                    ns.iter().sum::<usize>() as f64 / ns.len() as f64
                };
                (bary, key[*c], *c)
            })
            .collect();
        keyed.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        *row = keyed.into_iter().map(|(_, _, c)| c).collect();
        place(row, pos);
    };
    for _ in 0..2 {
        for row in by_layer.iter_mut().skip(1) {
            sweep(row, &mut pos, &pred, true);
        }
        for l in (0..by_layer.len().saturating_sub(1)).rev() {
            let mut row = std::mem::take(&mut by_layer[l]);
            sweep(&mut row, &mut pos, &succ, false);
            by_layer[l] = row;
        }
    }
    let mut out = Layout::default();
    for (l, row) in by_layer.iter().enumerate() {
        for c in row {
            for v in &members[*c] {
                out.layers.insert(names[*v].clone(), l);
                out.order.push(names[*v].clone());
                if dist[*c].is_none() {
                    out.unreached.insert(names[*v].clone());
                }
            }
        }
    }
    for m in &members {
        if m.len() > 1 {
            out.cycles
                .push(m.iter().map(|v| names[*v].clone()).collect());
        }
    }
    out.cycles.sort();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(list: &[&str]) -> Vec<String> {
        list.iter().map(|x| (*x).to_owned()).collect()
    }

    fn e(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter()
            .map(|(a, b)| ((*a).to_owned(), (*b).to_owned()))
            .collect()
    }

    fn entries(list: &[&str]) -> BTreeSet<String> {
        list.iter().map(|x| (*x).to_owned()).collect()
    }

    /// F10: graphs with cycles, unreachable parts and ties: layer and order twice, and with the
    /// nodes and edges given in another order: identical layers and orders.
    #[test]
    fn f10_cycles_unreachable_parts_and_ties_are_stable() {
        let nodes = s(&[
            "cli", "cmd", "budget", "report", "core", "io", "a", "b", "orphan", "tool", "util",
        ]);
        let edges = e(&[
            ("cli", "cmd"),
            ("cmd", "budget"),
            ("cmd", "report"),
            ("budget", "core"),
            ("report", "core"),
            ("core", "io"),
            ("cmd", "io"),
            // a cycle
            ("budget", "a"),
            ("a", "b"),
            ("b", "a"),
            // not reached from the entry
            ("tool", "util"),
            ("orphan", "orphan"),
        ]);
        let first = layout(&nodes, &edges, &entries(&["cli"]));
        let again = layout(&nodes, &edges, &entries(&["cli"]));
        assert_eq!(first, again);
        let mut nodes2 = nodes.clone();
        nodes2.reverse();
        let mut edges2 = edges.clone();
        edges2.reverse();
        edges2.push(("cli".into(), "cmd".into()));
        let shuffled = layout(&nodes2, &edges2, &entries(&["cli"]));
        assert_eq!(first, shuffled);

        let layer = |n: &str| first.layers[n];
        assert_eq!(layer("cli"), 0);
        assert_eq!(layer("cmd"), 1);
        assert_eq!((layer("budget"), layer("report")), (2, 2));
        assert_eq!(layer("core"), 3);
        // `io` is reached by a path of 1 and of 4: the longest counts.
        assert_eq!(layer("io"), 4);
        // The cycle is one component, placed together.
        assert_eq!((layer("a"), layer("b")), (3, 3));
        assert_eq!(first.cycles, vec![s(&["a", "b"])]);
        let a = first.order.iter().position(|x| x == "a").unwrap();
        let b = first.order.iter().position(|x| x == "b").unwrap();
        assert_eq!(a.abs_diff(b), 1);
        // Not reached: under the last layer, layered among themselves.
        assert_eq!(first.unreached, entries(&["orphan", "tool", "util"]));
        assert_eq!((layer("orphan"), layer("tool"), layer("util")), (5, 5, 6));
        // Ties by path, then barycenters keep children under their parents.
        assert_eq!(first.order[..2], s(&["cli", "cmd"]));
        let row2: Vec<&String> = first
            .order
            .iter()
            .filter(|n| first.layers[*n] == 2)
            .collect();
        assert_eq!(row2, vec!["budget", "report"]);
    }

    #[test]
    fn f10_without_entries_everything_is_layered_from_its_sources() {
        let nodes = s(&["main", "core", "report", "storage"]);
        let edges = e(&[
            ("main", "core"),
            ("main", "report"),
            ("main", "storage"),
            ("report", "core"),
            ("storage", "core"),
        ]);
        let l = layout(&nodes, &edges, &BTreeSet::new());
        assert_eq!(l.layers["main"], 0);
        assert_eq!(l.layers["report"], 1);
        assert_eq!(l.layers["storage"], 1);
        assert_eq!(l.layers["core"], 2);
        assert_eq!(l.unreached.len(), 4);
    }

    #[test]
    fn f10_barycenters_order_a_layer_by_its_parents() {
        // z's parent is left, a's parent is right: the barycenter puts z before a.
        let nodes = s(&["root", "left", "right", "z", "a"]);
        let edges = e(&[
            ("root", "left"),
            ("root", "right"),
            ("left", "z"),
            ("right", "a"),
        ]);
        let l = layout(&nodes, &edges, &entries(&["root"]));
        let row: Vec<&String> = l.order.iter().filter(|n| l.layers[*n] == 2).collect();
        assert_eq!(row, vec!["z", "a"]);
        let big: Vec<String> = (0..5000).map(|i| format!("n{i:05}")).collect();
        let chain: Vec<(String, String)> = big
            .windows(2)
            .map(|w| (w[0].clone(), w[1].clone()))
            .collect();
        let deep = layout(&big, &chain, &entries(&["n00000"]));
        assert_eq!(deep.layers["n04999"], 4999);
    }
}
