//! Port of src/lib/cluster.ts: SERP-overlap clustering and embedding clustering.

use crate::util::norm_url;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug)]
pub struct Cluster {
    pub primary: String,
    pub keywords: Vec<String>,
    pub intersections: Vec<usize>,
}

impl Cluster {
    pub fn to_json(&self) -> Value {
        json!({ "primary": self.primary, "keywords": self.keywords, "intersections": self.intersections })
    }
    pub fn from_json(v: &Value) -> Self {
        Cluster {
            primary: crate::js::str_or(&v["primary"], ""),
            keywords: crate::js::arr(&v["keywords"])
                .iter()
                .map(crate::js::string)
                .collect(),
            intersections: crate::js::arr(&v["intersections"])
                .iter()
                .map(|x| x.as_u64().unwrap_or(0) as usize)
                .collect(),
        }
    }
}

fn set_of(urls: Option<&Vec<String>>, top_n: usize) -> HashSet<String> {
    urls.map(|u| u.iter().take(top_n).map(|x| norm_url(Some(x))).collect())
        .unwrap_or_default()
}

fn shared(a: &HashSet<String>, b: &HashSet<String>) -> usize {
    a.iter().filter(|x| b.contains(*x)).count()
}

/// `algo`: "default", "strict" or "balanced".
pub fn cluster_serps(
    order: &[String],
    serps: &HashMap<String, Vec<String>>,
    threshold: usize,
    algo: &str,
    top_n: usize,
) -> (Vec<Cluster>, Vec<String>) {
    let sets: HashMap<&str, HashSet<String>> = order
        .iter()
        .map(|k| (k.as_str(), set_of(serps.get(k), top_n)))
        .collect();
    let mut used: HashSet<&str> = HashSet::new();
    let mut clusters = Vec::new();
    let mut unclustered = Vec::new();
    let ratio_for = |size: usize| {
        if size <= 5 {
            1.0
        } else if size <= 10 {
            0.8
        } else {
            0.6
        }
    };
    for primary in order {
        if used.contains(primary.as_str()) {
            continue;
        }
        let ps = &sets[primary.as_str()];
        if ps.is_empty() {
            unclustered.push(primary.clone());
            used.insert(primary);
            continue;
        }
        let mut members = vec![primary.clone()];
        let mut inter = vec![ps.len()];
        used.insert(primary);
        for k in order {
            if used.contains(k.as_str()) {
                continue;
            }
            let ks = &sets[k.as_str()];
            if ks.is_empty() {
                continue;
            }
            let sp = shared(ps, ks);
            if sp < threshold {
                continue;
            }
            if algo == "default" {
                members.push(k.clone());
                inter.push(sp);
                used.insert(k);
                continue;
            }
            let ok = members
                .iter()
                .filter(|m| shared(&sets[m.as_str()], ks) >= threshold)
                .count();
            let need = if algo == "strict" {
                members.len()
            } else {
                (ratio_for(members.len() + 1) * members.len() as f64).ceil() as usize
            };
            if ok >= need {
                members.push(k.clone());
                inter.push(sp);
                used.insert(k);
            }
        }
        if members.len() == 1 {
            unclustered.push(primary.clone());
        } else {
            clusters.push(Cluster {
                primary: primary.clone(),
                keywords: members,
                intersections: inter,
            });
        }
    }
    (clusters, unclustered)
}

/// Add new keywords to existing clusters without rebuilding.
pub fn distribute(
    mut clusters: Vec<Cluster>,
    new_keywords: &[String],
    serps: &HashMap<String, Vec<String>>,
    threshold: usize,
    top_n: usize,
) -> (Vec<Cluster>, Vec<String>) {
    let prim: Vec<HashSet<String>> = clusters
        .iter()
        .map(|c| set_of(serps.get(&c.primary), top_n))
        .collect();
    let mut unclustered = Vec::new();
    for k in new_keywords {
        let ks = set_of(serps.get(k), top_n);
        let (mut best, mut best_n) = (None, 0);
        for (i, ps) in prim.iter().enumerate() {
            let n = shared(ps, &ks);
            if n >= threshold && n > best_n {
                best = Some(i);
                best_n = n;
            }
        }
        match best {
            Some(i) => {
                clusters[i].keywords.push(k.clone());
                clusters[i].intersections.push(best_n);
            }
            None => unclustered.push(k.clone()),
        }
    }
    (clusters, unclustered)
}

/// Greedy leader clustering on embeddings (cosine). Items sorted by importance.
/// Returns (leader, members as (key, similarity)).
pub fn cluster_vectors(
    items: &[(String, Vec<f64>)],
    threshold: f64,
) -> Vec<(String, Vec<(String, f64)>)> {
    let norm = |v: &[f64]| {
        let n = v.iter().map(|x| x * x).sum::<f64>().sqrt();
        let n = if n == 0.0 { 1.0 } else { n };
        v.iter().map(|x| x / n).collect::<Vec<f64>>()
    };
    struct C {
        leader: String,
        centroid: Vec<f64>,
        count: f64,
        members: Vec<(String, f64)>,
    }
    let mut clusters: Vec<C> = Vec::new();
    for (key, vec) in items {
        let v = norm(vec);
        let (mut best, mut best_sim) = (None, -1.0);
        for (ci, c) in clusters.iter().enumerate() {
            let dot: f64 = c.centroid.iter().zip(&v).map(|(a, b)| a * b).sum();
            let len = c.centroid.iter().map(|x| x * x).sum::<f64>().sqrt();
            let sim = dot / if len == 0.0 { 1.0 } else { len };
            if sim > best_sim {
                best_sim = sim;
                best = Some(ci);
            }
        }
        match best {
            Some(ci) if best_sim >= threshold => {
                let cl = &mut clusters[ci];
                cl.members.push((key.clone(), best_sim));
                for (d, x) in cl.centroid.iter_mut().enumerate() {
                    *x = (*x * cl.count + v.get(d).copied().unwrap_or(f64::NAN)) / (cl.count + 1.0);
                }
                cl.count += 1.0;
            }
            _ => clusters.push(C {
                leader: key.clone(),
                centroid: v,
                count: 1.0,
                members: vec![(key.clone(), 1.0)],
            }),
        }
    }
    clusters
        .into_iter()
        .map(|c| (c.leader, c.members))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn overlap_clusters() {
        let order: Vec<String> = ["a", "b", "c"].iter().map(|s| s.to_string()).collect();
        let mut serps = HashMap::new();
        serps.insert(
            "a".to_string(),
            vec![
                "https://x.com/1".into(),
                "https://x.com/2".into(),
                "https://x.com/3".into(),
            ],
        );
        serps.insert(
            "b".to_string(),
            vec!["https://www.x.com/1/".into(), "https://x.com/2".into()],
        );
        serps.insert("c".to_string(), vec!["https://y.com/".into()]);
        let (c, u) = cluster_serps(&order, &serps, 2, "default", 10);
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].keywords, vec!["a", "b"]);
        assert_eq!(c[0].intersections, vec![3, 2]);
        assert_eq!(u, vec!["c"]);
    }
}
