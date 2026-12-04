use super::CfgEdgeView;
use rrudrok_storage_v13::FunctionFlowBlock;
use std::collections::HashMap;

pub(super) fn mark_cycles(blocks: &[FunctionFlowBlock], edges: &mut [CfgEdgeView<'_>]) {
    // An edge belongs to a directed cycle if its endpoints lie in the same
    // strongly connected component. Use iterative walks for large functions.
    let index: HashMap<_, _> = blocks
        .iter()
        .enumerate()
        .map(|(i, b)| (b.start.as_str(), i))
        .collect();
    let endpoints = |source: &str, target: Option<&str>, status: &str| {
        if status != "resolved" {
            return None;
        }
        Some((*index.get(source)?, *index.get(target?)?))
    };
    let mut next = vec![Vec::new(); blocks.len()];
    let mut prev = vec![Vec::new(); blocks.len()];
    let mut can_cycle = false;
    for edge in edges.iter_mut() {
        edge.in_cycle = false;
        if let Some((a, b)) = endpoints(edge.source, edge.target, edge.status) {
            next[a].push(b);
            prev[b].push(a);
            can_cycle |= b <= a;
        }
    }
    if !can_cycle {
        return;
    }

    let mut seen = vec![false; blocks.len()];
    let mut finished = Vec::with_capacity(blocks.len());
    let mut stack = Vec::new();
    for root in 0..blocks.len() {
        if seen[root] {
            continue;
        }
        seen[root] = true;
        stack.push((root, 0));
        while let Some((node, child)) = stack.last_mut() {
            if let Some(&other) = next[*node].get(*child) {
                *child += 1;
                if !seen[other] {
                    seen[other] = true;
                    stack.push((other, 0));
                }
            } else {
                finished.push(*node);
                stack.pop();
            }
        }
    }
    let mut component = vec![usize::MAX; blocks.len()];
    let mut pending = Vec::new();
    for root in finished.into_iter().rev() {
        if component[root] != usize::MAX {
            continue;
        }
        component[root] = root;
        pending.push(root);
        while let Some(node) = pending.pop() {
            for &other in &prev[node] {
                if component[other] == usize::MAX {
                    component[other] = root;
                    pending.push(other);
                }
            }
        }
    }
    for edge in edges {
        edge.in_cycle = endpoints(edge.source, edge.target, edge.status)
            .is_some_and(|(a, b)| component[a] == component[b]);
    }
}
