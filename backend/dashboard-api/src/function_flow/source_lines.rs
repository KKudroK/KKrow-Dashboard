use rrudrok_storage_v13::{parse_hex_addr, StoredFunctionFlow};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

/// Older structured listings mapped control statements to the block start or
/// the previous emitted expression. Use the saved terminator PC when the
/// statement and the original block agree, before any trap splits that block.
pub(super) fn repair_control_lines(flow: &mut StoredFunctionFlow) {
    if flow.pseudocode_mode.as_deref() != Some("structured") || flow.pseudocode_line_map.is_empty()
    {
        return;
    }
    let Some(text) = flow.pseudocode_text.as_deref() else {
        return;
    };
    let lines: Vec<_> = text.lines().collect();
    let blocks: BTreeMap<_, _> = flow
        .blocks
        .iter()
        .filter_map(|b| {
            let start = parse_hex_addr(&b.start)?;
            let end = parse_hex_addr(&b.end)?;
            let last = parse_hex_addr(b.terminator_pc.as_deref()?)?;
            (start <= last && last < end).then_some((start, (end, last, b)))
        })
        .collect();
    let jumps: HashSet<_> = flow
        .edges
        .iter()
        .filter(|e| matches!(e.kind.as_str(), "jump" | "branch_true"))
        .filter_map(|e| {
            Some((
                parse_hex_addr(&e.source)?,
                parse_hex_addr(e.target.as_deref()?)?,
            ))
        })
        .collect();

    for entry in &mut flow.pseudocode_line_map {
        let Some(line) = entry
            .get("line")
            .and_then(Value::as_u64)
            .and_then(|n| usize::try_from(n).ok())
            .and_then(|n| n.checked_sub(1))
            .and_then(|i| lines.get(i))
        else {
            continue;
        };
        let line = line.trim();
        let Some(pcs) = entry.get_mut("pcs").and_then(Value::as_array_mut) else {
            continue;
        };
        let [mapped] = pcs.as_mut_slice() else {
            continue;
        };
        let Some(pc) = mapped.as_str().and_then(parse_hex_addr) else {
            continue;
        };
        let Some((&start, &(end, last, block))) = blocks.range(..=pc).next_back() else {
            continue;
        };
        if pc >= end || pc == last {
            continue;
        }
        let direct = line.split_once("goto loc_").and_then(|(_, rest)| {
            let target = rest.trim_end_matches([';', '}', ' ']);
            parse_hex_addr(target)
        });
        let matches = match block.terminator.as_str() {
            "jump" => {
                line.starts_with("goto loc_") && direct.is_some_and(|t| jumps.contains(&(start, t)))
            }
            "indirect_jump" => line.starts_with("goto *"),
            "conditional_jump" => {
                (line.starts_with("if ") || line.starts_with("while ") || line.starts_with("for "))
                    && (line.ends_with(" {") || direct.is_some_and(|t| jumps.contains(&(start, t))))
            }
            "return" => line == "return" || line == "return;" || line.starts_with("return "),
            "trap" => line.starts_with("trap()"),
            _ => false,
        };
        if matches {
            *mapped = Value::String(format!("{last:#x}"));
        }
    }
}
