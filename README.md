<div align="center">

<img src="./assets/logo.svg" alt="Ocean logo" width="144" />

---

**Agent Harness Enhancement Application**

Agents through the CLI, humans through the GUI. Two entries, one set of Markdown assets -- create, execute, correct, iterate: the loop runs on your machine.

<p align="center">
  <a href="https://opensource.org/licenses/MIT"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-yellow.svg"></a>
  <a href="https://github.com/zhangz1w3nCode/Ocean/releases"><img alt="Release" src="https://img.shields.io/github/v/release/zhangz1w3nCode/Ocean"></a>
  <a href="https://github.com/zhangz1w3nCode/Ocean/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/zhangz1w3nCode/Ocean?style=social"></a>
  <a href="https://github.com/zhangz1w3nCode/Ocean"><img alt="Last commit" src="https://img.shields.io/github/last-commit/zhangz1w3nCode/Ocean"></a>
</p>

[English](./README.md) | [中文](./README_CN.md)

</div>

<p align="center">
  <img src="./assets/preview.png" alt="Ocean preview" width="800" />
</p>

---

## Where Ocean Sits

```mermaid
flowchart TB
    subgraph layer3["The layer above agents"]
        ocean["Ocean<br/>manage · orchestrate · enhance"]
    end
    subgraph layer2["The layer above LLMs"]
        harness["Agent / Harness<br/>pi · Claude Code · Codex …"]
    end
    subgraph layer1["Model layer"]
        llm["LLM"]
    end
    ocean -->|"enhances"| harness
    harness -->|"wraps"| llm
```

**The harness is to the LLM what Ocean is to the agent.**

A harness wraps the LLM with tools, loops, and context, turning it into an agent that gets real work done; Ocean wraps agents with management and orchestration, letting their capability assets accumulate, compose, and compound.

The enhancement lands in three places:

- **Assets** -- 7 types of capability assets managed in one place, cross-referenced: capabilities have somewhere to accumulate
- **Workflows** -- multi-step agent work becomes instantiable, replayable process: one-off executions turn into reusable capability
- **Iterations** -- humans correct, agents revise, workflows re-run: every round is a version, and capabilities compound

Ocean does not do the harness's job -- it does not wrap LLMs or take over agent runtimes. It occupies exactly one layer: above agents.

## Humans and Agents

Ocean treats both kinds of users as first-class -- different entries, same data:

```mermaid
flowchart TB
    human["Human"]
    agent["Agent"]
    gui["Electron desktop / local web"]
    cli["ocean CLI<br/>--json on every command"]
    assets[("One shared set of Markdown assets<br/>.ocean/agents · .ocean/skills · .ocean/knowledges<br/>.ocean/nodes · .ocean/resources · .ocean/workflows · .ocean/tasks")]
    human --> gui
    agent --> cli
    gui --> assets
    cli --> assets
```

- **For agents** -- the `ocean` CLI: namespaces covering every asset type, workflow execution, review, and eval data, machine-readable output
- **For humans** -- the desktop GUI (and local web): visual editing, knowledge graph, drag-and-drop orchestration
- **One set of data** -- both entries operate on the same Markdown files; edit them with any text editor and Ocean picks them up. Zero data lock-in.

## Self-Iteration

The real value of two entries is this loop:

```mermaid
flowchart LR
    A["Create assets<br/>agent · human"] --> B["Orchestrate workflow<br/>agent · human"]
    B --> C["Instantiate & execute<br/>agent"]
    C --> D{"Correct<br/>human"}
    D -->|"not yet"| E["Revise workflow<br/>agent"]
    E --> C
    D -->|"passes"| F["Capability settles"]
    F -.->|"feeds the next round"| A
```

Agents create assets, orchestrate workflows, instantiate, execute, and revise against corrections; humans step in only at the hinge -- judging results and issuing corrections. Every round is a version: revisions land as changes to Markdown files and meta-data/flow.json, artifacts are kept as v1 / v2 / v3, trace.jsonl records the whole run, and the workflow is re-instantiated until it passes. Whatever passes settles into assets and feeds the next round.

Enhancement is not a one-time deliverable -- it is the byproduct of this loop turning.

## Why Ocean

Harnesses turned LLMs into agents, but nobody owns the agents' capabilities: skills scattered across `.pi/skills/`, agent definitions scattered across `.claude/agents/`, and knowledge, nodes, resources, and workflows each in their own silos with no cross-references. The more agents you run, the less your capabilities compound.

Ocean fills this layer, turning those scattered Markdown files into a coherent, manageable system:

- **Reference, not copy** -- Assets are linked through path references and `%` WikiLinks instead of being duplicated. Only `[[...]]` links enter the asset reference graph; the standalone backtick path inserted by `@` is deliberately not indexed. A single source of truth means editing a shared asset or knowledge entry automatically reflects everywhere it is referenced.
- **Knowledge as a graph** -- Knowledge entries are stored as individual Markdown files and connected via WikiLinks with labeled relationships. The entire knowledge network is rendered as an interactive force-directed graph where you can click any node to view details, and tune physics parameters like centripetal force and node distance.
- **Zero data lock-in** -- All data is stored as standard Markdown files in the project's asset directories. You can edit them with any text editor, or manage them through Ocean's GUI or CLI.
- **Fully local** -- No cloud services, no accounts, no data uploads. Your assets stay on your machine.
- **Visual orchestration** -- Compose complex workflows by dragging and connecting nodes on a canvas. Each node is interactive -- click to configure, drag to reposition, branch to create decision paths. The visual approach makes multi-step workflows tangible and intuitive to build.

## Asset System

Ocean manages 7 types of agent assets, each with full CRUD, Markdown preview, and reference linking:

| Asset | Storage | Description |
|-------|---------|-------------|
| Agents | `.ocean/agents/` | Agent profiles: model selection, role instructions, custom icons; `pi` / `claude` / `codex` YAML blocks |
| Skills | `.ocean/skills/` | Skill packages with SKILL.md, scripts, references, and examples |
| Knowledge | `.ocean/knowledges/` | Business knowledge: tags, categories, domains, WikiLinks, and a visual graph |
| Nodes | `.ocean/nodes/` | Reusable workflow building blocks |
| Resources | `.ocean/resources/` | Reference resource files |
| Workflows | `.ocean/workflows/` | Workflow definitions, local nodes, instances, and artifacts |
| Tasks | `.ocean/tasks/` | Task library: tasks, contexts, and processing timelines |

All assets live under `.ocean/`. The switchable asset source (Settings > Source: `claude`, `pi`, or `codex`) determines which agent YAML block is read and written; it does not move the asset directories.

## Features

### Asset Management & Cross-Asset References

- **`@` reference** -- Type `@` in the Markdown editor to insert a standalone backtick path. By owner decision it does not enter the reference index and its behavior remains unchanged.
- **`%` WikiLink** -- Type `%` to insert ``[[`path`]]`` or ``[[`path`|relation]]``. These links are indexed across the six managed asset kinds; workflow references come only from global-node `nodeRefPath` entries in `meta-data/flow.json`.

For each saved asset, Ocean regenerates this outbound declaration in the asset's own frontmatter:

```yaml
reference:
  - type: nodes
    name: example
    relation: optional free-text label
```

The declared `type` + `name` set must exactly match the resolvable links parsed from the body. `relation` is never inferred and is ignored by set comparison. An empty reference set omits the field. A resolvable path is still declared when its target asset does not exist; the graph exposes that node with `missing: true` for doctor reporting.

Legacy bare names (`[[name]]`) resolve skills first, then workflows. A same-name skill/workflow pair is ambiguous: it gets no `type`, is omitted from `reference`, and is reported in the unresolved list without failing save or approval.

Library links such as `skills/` and codebase links such as `codebases/<name>/` remain valid body links, but they are not six-kind asset references. They go to the ignored list for doctor reporting, as do skipped symlinks and the generated `knowledges/INDEX.md`. Graph nodes use `{ kind, name, path }`; edge `from` / `to` values are stable `<kind>/<name>` identifiers. `reference.graphDepth` lives in `.ocean/setting/general.json`; values that are not positive integers fall back to 1 and produce a doctor warning.

Every piece of content exists in exactly one place: no version drift, no stale copies. Each improvement to a shared asset compounds across the whole system -- the more you reference, the greater the return.

### Workflows: Orchestration & Execution

- Drag-and-drop flow editor built on React Flow: 6 node types (Start, End, Process, Decision, Business, Local), Dagre auto-layout, grid snapping, multi-select, copy/paste, context menu
- Decision-node branch management with dynamic output handles
- Instance execution: progress graph (follow mode, ghost pre-render of candidate successors), trace timelines, browser-style instance tabs
- Artifacts: card grid, search, versioning, and diff comparison
- LLM-based artifact review at the `complete` stage
- Generates structured WORKFLOW.md output with Mermaid flowcharts and step-by-step execution paths

### Knowledge: Graph & Catalog

- Force-directed knowledge graph (D3-force): dynamic node sizing, relationship labels, in/out-degree coloring, tunable physics
- Knowledge catalog page: nested sidebar layout, WYSIWYG live rich-text editing (mermaid block rendering)
- Related-knowledge mini graph side panel: recomputed on the local subgraph, viewport-fitted after force convergence
- Knowledge domains and CLI search

### Asset Review & Local Hosting

- All six asset kinds (nodes / resources / agents / knowledges / skills / workflows) live in one local git repo at `.ocean/.git`, committing to a configurable hosting branch (default `ocean-assets`)
- Every create/update is queued first (`.ocean/reviewQueue/`) and only lands on disk — with one commit for that asset — after approval; rejection only edits the queued snapshot
- Top-level "Review" menu: review management (pending / rejected / approved, type filter and search, per-file diff) and settings (hosting status, branch, LLM commit messages)
- Asset lists show a pending badge; optional LLM-generated Angular-style commit messages
- CLI parity: `ocean review list|show|approve|reject|status|init|branch`

### Task Library

- Task management: linked-task multi-select, capsule input, full CRUD
- Task context read/write and trace
- Processing timeline: ReactFlow horizontal node-chain graph with click-to-highlight and detail panels
- Equivalent CLI capability (`ocean task`)

### AI-Powered Content Creation

- **Manual creation** -- Write content directly
- **LLM creation** -- Generate content using AI with customizable prompt templates
- **Agentic creation** -- AI autonomously creates content using tools and file system access
- Agentic toolset: `file-read`, `file-write`, `file-edit`, `bash-execute`
- 9 LLM providers: OpenAI, Anthropic, Azure, Google, Groq, xAI, Mistral, OpenRouter, plus OpenAI-compatible custom endpoints
- Content optimization with git diff-style comparison

### Markdown Editor & Rendering

- CodeMirror 6-based Markdown editor with syntax highlighting and `@`-mention completion
- GitHub Flavored Markdown rendering (tables, strikethrough, task lists)
- Mermaid diagram rendering
- Code block syntax highlighting (highlight.js)
- Rehype-raw for embedded HTML support

## Ocean CLI

The unified entry for agents, operating on the same assets as the GUI:

| Namespace | Capabilities |
|-----------|--------------|
| `workflow` | Workflow CRUD, graph editing, instance execution (next / complete / fail / choose / status), artifact queries (versioning / diff / timeline), local nodes |
| `knowledge` | Knowledge CRUD, search, domain management |
| `task` | Task CRUD, context, trace, search |
| `node` / `resource` / `agent` / `skill` | CRUD for each |
| `reference` | Reference graph queries (`in` / `out` / `impact` / `graph`) and `doctor` self-check |
| `eval` | Eval data namespaces: trace collection / anchoring / extraction (`eval trace ...`), candidates (`eval candidate list` / `show` / `promote`), extraction batches (`eval batches` / `batch`), and the posterior asset-strength ledger (`eval strength record` / `list` / `show`) |
| `setting` | Project settings: LLM provider/model inspection (`setting llm`) and asset source (`setting source`) |

Every command supports `--json` (machine-readable) and `--help`; table and box output is rendered by an internal width-aware renderer (`electron/source/cli/ui.ts`), which adapts to the terminal width and falls back to `OCEAN_WIDTH` / `COLUMNS` when running under a pipe.

Installation: one click in the desktop app (Settings > CLI Agent) -- writes an `ocean` wrapper (to `/usr/local/bin` first, then `/opt/homebrew/bin`, falling back to `~/.ocean/bin` with automatic PATH configuration).

```bash
ocean workflow list --json
ocean knowledge search "architecture"
ocean task read <task-name>
```

### Reference graph and `--reference`

`ocean reference` always reads the live `.ocean/` on disk, rescans every call, and never caches:

```bash
ocean reference in nodes/example             # inbound / reverse: who points at this asset
ocean reference out nodes/example --json     # outbound / forward: what this asset points at
ocean reference impact skills/base --depth 2 # transitive reverse closure (design files only)
ocean reference graph --format mermaid       # json (default) | dot | mermaid
ocean reference graph --center nodes/a --depth 2   # local subgraph around nodes/a
ocean reference doctor --json                # exit 1 when error-level issues exist
ocean reference init --json                  # backfill reference for existing assets into the review queue (managed projects only; idempotent)
```

`impact` scans only the six design asset kinds, so workflow instances and run-time artifacts are excluded. Without `--depth` it reads `reference.graphDepth` from `.ocean/setting/general.json` (default 1); a non-positive or non-integer `--depth` falls back to that configured/default depth with a warning. `graph --format json` is exactly the core `{ nodes, edges }`; `dot` and `mermaid` only convert that graph. With `--center <kind>/<name>`, `graph` emits the local subgraph within `--depth` hops (undirected: inbound + outbound; default `reference.graphDepth`); without `--center` it emits the full graph, and passing `--depth` alone is a usage error (exit 2).

`create` / `update` for the five single-asset namespaces and `workflow save` accept a repeatable `--reference <kind>:<name>[:<label>]`. It is a validation flag: the `kind` + `name` set must exactly match the references parsed from the body `[[...]]` links. A body link missing from `--reference`, a target supplied by `--reference` that the body does not contain, or `--reference` on a body with no links is a usage error (exit 2) and writes nothing. `label` is excluded from set comparison and, when present, overrides the persisted `relation` for that target (body `|old` becomes `relation: new`; a body link without a label gets the CLI label). The CLI does not rewrite the body. `doctor` exits 1 for error-level findings, including dangling targets (a reference to a missing asset); ambiguous bare names, malformed `[[`, legacy prefixes and ignored links are warnings.

`ocean reference init [--json]` backfills references for existing assets. Assets are enumerated from **the review branch HEAD plus brand-new assets that exist only on disk**, so a tracked asset whose primary file was deleted from a dirty worktree is still processed from HEAD instead of silently disappearing. For assets already tracked on the review branch HEAD it builds the snapshot from the **branch HEAD content** (the working copy is only used for brand-new assets that HEAD does not yet contain), recomputes each asset's `reference` from its body with the same rules as a normal save, and then compares the **rewritten main Markdown** (review-only fields such as `reviewStatus` stripped) against live. Bare-name resolution (`[[same]]`) uses the same HEAD-plus-new-disk name index, so deleting one of two same-named HEAD assets in a dirty worktree cannot turn an ambiguity into a bogus reference. Assets whose rewritten main Markdown already matches live are skipped; anything that differs is enqueued as a pending snapshot — including a `relation`/format drift where the `type`+`name` set is unchanged (this is what a normal save would enqueue for the reference change; `source` is `update` for tracked assets and `create` for new ones). Assets that already have a pending entry are skipped without being overwritten, but if their current body has a parse problem the diagnostic is surfaced as a `warning`. A malformed body, an invalid/duplicate `reference` field, an ambiguous or unknown bare name, an invalid link path, a name with leading/trailing whitespace, or a non-text/symlink primary file is reported per-asset as `failed` without blocking the others (non-text/symlink primaries still count toward `total`). When two files normalize to the same asset name (for example `nodes/a.md` with `nodes/a .md`, or `skills/s/` with `skills/s /`), every conflicting file is reported as `failed` with all paths listed, and `total` always equals processed plus failed. The command only works on managed projects (`.ocean/.git`); otherwise it exits 2 and asks you to run `ocean review init` first. With `--json` the same object shape (`schemaVersion`, `success`, `total`, `results`, `counts`, plus `error` for entry-level failures) is printed to stdout for both success and failure; exit codes stay 2 for unmanaged projects and 1 for a broken repository. It is idempotent: a second run adds no new queue entries.

### Asset posterior strength (`ocean eval strength`)

`ocean eval strength` appends ExpeL-style rule-strength events to the file ledger `.ocean/eval/strength.jsonl`; it never edits asset frontmatter or asset files. Defaults are `create +2`, `agree +1`, `edit +1`, `disagree -1`; when the number of active entries reaches `strength.maxEntries`, `agree` / `disagree` use `strength.listFullPenalty` (default `-3`). Configuration lives in `.ocean/setting/eval.json` and falls back to built-in defaults when absent. A repeated `--id` is idempotent (omitting `--id` generates a new event id), and `score <= retireThreshold` (default `0`) only produces a `retired` recommendation — no asset is deleted or modified.

```bash
ocean eval strength record nodes/example --event create --id review-123 --json
ocean eval strength list --json
ocean eval strength show nodes/example --json
```

### Traces (`ocean eval trace`)

`ocean eval trace` collects local Codex / Pi session JSONL into `.ocean/traces/<trace_id>/` — `meta.json` plus `events.jsonl`, with one normalized event schema (`message`, `tool_call`, `tool_result`, `error`; `user_correction` / `test_result` are reserved for later stages). It is collection only: no extraction, review, database writes, or changes to other `.ocean` assets.

```bash
ocean eval trace ingest path/to/session.jsonl          # auto: first line session_meta → codex, session → pi
ocean eval trace ingest path/to/session.jsonl --harness pi --json
ocean eval trace scan --dir ~/.codex/sessions --since 2026-12-01 --json
ocean eval trace list --json                           # a JSON array
ocean eval trace show <trace_id> --limit 20 --json
```

- `ingest` accepts a file or `-` (stdin); `--harness` defaults to `auto`.
- `scan` recursively picks only `.jsonl`, does not follow symlinks, and filters by file mtime for `--since YYYY-MM-DD`.
- Writes are idempotent on `trace_id + seq`: re-ingesting the same session adds no event rows. Files are replaced atomically (tmp + rename), and concurrent ingests of the same trace are serialized within the process.
- Damaged JSONL lines are skipped, counted as `damaged`, and never abort the ingest.
- `sk-...`, `ghp_` / `gho_` / `ghs_`, `Bearer` tokens, and `api_key=` values are stored as `[REDACTED]`.

### Trace anchors (`ocean eval trace anchor`)

`ocean eval trace anchor` applies four explainable rules to one trace's normalized events and writes `.ocean/traces/<trace_id>/anchors.jsonl` (one JSON anchor per line). It is pure rules: no model calls, no database, and no changes to `events.jsonl` or any other `.ocean` asset. Recomputing the same input produces the same anchors and the same `anchor_id` (a stable hash of `trace_id`, `kind`, `startSeq`, `endSeq`).

```bash
ocean eval trace anchor <trace_id> [--json] [--force]
ocean eval trace anchor --all [--since YYYY-MM-DD] [--json] [--force]
ocean eval trace anchors [trace_id] [--json]
```

- `anchor` atomically rewrites `anchors.jsonl`. A trace that already has `anchors.jsonl` is skipped unless `--force` is passed.
- `anchor --all` processes every trace; `--since` filters by the trace's `last_ts` (falling back to `updated_at`), not by file mtime.
- `anchors` is read-only. Without a `trace_id` it merges all computed traces, and `--json` always prints an array (empty when nothing is anchored).
- Anchor fields: `anchor_id`, `trace_id`, `kind`, `startSeq`, `endSeq`, `evidenceSeqs`, `ruleId`, `confidence` (`rule` or `heuristic`), `detail`; recovered tool failures also carry `recovered: true`.

| kind | rule |
|---|---|
| `tool_failure` | `tool_result` with `status=failed`; `recovered=true` when the same tool succeeds within the next 3 events |
| `user_correction` | `role=user` matching a correction keyword; the range extends back at most 5 events |
| `verification` | `kind=test_result`, or `tool_result` content matching a pass pattern |
| `decision` | assistant message matching both a decision keyword and a multi-option cue; `confidence=heuristic` |

The vocabulary lives in `.ocean/setting/anchors.json` (optional). A missing or broken file falls back to the built-in defaults below; any provided list replaces that default list, and an empty list disables that cue. `verificationPassPatterns` are case-insensitive regular expressions.

```json
{
  "userCorrectionKeywords": [
    "不对",
    "错了",
    "不是这样",
    "不是这个意思",
    "纠正一下",
    "我说的是",
    "我是说",
    "重新做",
    "别这样",
    "wrong",
    "that's not",
    "incorrect",
    "i meant",
    "i said"
  ],
  "decisionKeywords": [
    "决定",
    "选择",
    "选定",
    "采用",
    "就用",
    "就按",
    "决定用",
    "结论是",
    "我选",
    "decision",
    "decided",
    "choose",
    "chose",
    "go with",
    "let's use",
    "we'll use",
    "plan is"
  ],
  "decisionOptionCues": [
    "还是",
    "或者",
    "选项",
    "二选一",
    "三选一",
    "权衡",
    "取舍",
    "vs",
    "versus",
    "either",
    "alternatively",
    "trade-off"
  ],
  "verificationPassPatterns": [
    "\\b\\d+\\s+(?:tests?\\s+)?passed\\b",
    "\\b(?:all\\s+)?tests?\\s+passed\\b",
    "\\b0\\s+failed\\b",
    "(?:^|\\n)\\s*PASS\\b",
    "✓"
  ]
}
```

### Extraction: anchors → candidates (`ocean eval trace extract`)

`ocean eval trace extract` turns anchors into structured candidates. The model is only allowed to fill fact fields; the candidate type is computed by code, never by the model. Each candidate is written atomically to `.ocean/candidates/<candidate_id>.json` (one file per candidate; no database and no other `.ocean` assets).

```bash
ocean eval trace extract <trace_id> [--anchor <anchor_id>] [--limit N] [--model <provider>/<model>|--model <model>] [--dry-run] [--json]
ocean eval candidate list [--trace <trace_id>] [--include-discarded] [--include-ephemeral] [--json]
ocean eval candidate show <candidate_id> [--json]
ocean eval candidate promote <candidate_id> [--name <n>] [--actor human[:name]|agent:<id>] [--dry-run] [--json]
```

The model must return exactly one JSON object with `claim`, `scope`, `evidence_quote`, `flags` (`imperative`, `has_reproduction`, `has_steps`, `has_tool_list`, `has_io_contract`, `is_task_state`, `is_role_definition`) and `confidence`. It must not output a type. Code derives the type in this fixed order:

| condition (first match wins) | type |
|---|---|
| `imperative=true` | `rule` |
| `has_reproduction=true` | `knowledge` |
| `has_steps=true` and `has_tool_list=true` | `skill` |
| `has_steps=true` and `has_tool_list=false` | `resource` |
| `has_io_contract=true` | `node` |
| `is_task_state=true` | `memory` |
| otherwise | `undetermined` |

Required fields are then checked per type. A missing requirement downgrades the candidate to `undetermined` (it stays `proposed`, with `typeDowngradedFrom` / `typeDowngradeReason`):

- `rule`: `imperative` plus counterexample evidence — the quoted event must be inside the anchor's `evidenceSeqs`, and the anchor must be `tool_failure` or `user_correction`.
- `knowledge`: non-empty `scope` and a valid `evidence_quote`.
- `skill`: `has_steps` + `has_tool_list`. `node`: `has_io_contract`. `memory`: `is_task_state`.

`evidence_quote` is a hard check: it must be a verbatim, case-sensitive substring of one event's `content` inside the anchor window (`windowBefore` / `windowAfter`). A miss discards the whole candidate (`status=discarded`, `discardReason=evidence_quote_not_in_window`). Model transport errors (timeout / HTTP / network) write `discarded` with `discardReason=model_error: ...` and are listed in `errors`; a non-JSON response writes `discarded` with `invalid json: ...`. Other anchors in the same batch still run. `--dry-run` prints payload summaries only: it never creates the client, never calls the model, and never writes candidates.

Candidate shape:

```json
{
  "candidate_id": "cand-0123456789abcdef",
  "trace_id": "…",
  "anchor_id": "…",
  "type": "rule",
  "claim": "…",
  "scope": "…",
  "evidence": { "seq": 42, "quote": "verbatim text" },
  "model": { "providerId": "…", "model": "…", "promptVersion": "…", "temperature": 0 },
  "status": "proposed"
}
```

`--model` selects the model for this run. It accepts `<provider>/<model>` (provider id or name) or a bare `<model>` that resolves against the current providers. Resolution priority is: `--model` (CLI) → the eval task's model (reserved, PR9) → `.ocean/setting/extract.json` → `defaultModel` in `.ocean/llm-config.json`. There is no silent fallback: an unknown model, or a bare name that matches more than one provider, exits 2 and points at `ocean setting llm` (listing the provider's `availableModels`). When a higher-priority source wins, the CLI prints `本次使用 <provider>/<model>（配置默认 <defaultModel>）`. `ocean setting llm` lists the configured providers and their models; `ocean setting source` reports the current asset source (pi / claude / codex).

Configuration lives in `.ocean/setting/extract.json` (optional; a missing or broken file falls back to the defaults):

```json
{
  "enabled": true,
  "providerId": "",
  "model": "",
  "temperature": 0,
  "maxTokens": 1024,
  "windowBefore": 3,
  "windowAfter": 3,
  "maxCandidatesPerRun": 5
}
```

An empty `providerId` / `model` falls back to the same provider resolution used by workflow artifact review (`.ocean/llm-config.json`, first enabled provider / its `defaultModel`). The request timeout is the shared 90s LLM timeout. `--limit` and `maxCandidatesPerRun` both cap the number of anchors processed in one invocation; the smaller one wins.

### Candidates and extraction batches (`ocean eval candidate` / `ocean eval batches`)

`ocean eval candidate list` reads `.ocean/candidates/*.json` and, by default, shows only `status=proposed` candidates that are not ephemeral. `ocean eval candidate show <candidate_id>` prints one candidate. `ocean eval candidate promote` applies the S1 structure gates and enqueues a draft asset into the review queue; it never approves the asset directly.

```bash
ocean eval candidate list --trace <trace_id> --json
ocean eval candidate show <candidate_id> --json
ocean eval candidate promote <candidate_id> --name <asset-name> --actor human:e2e --dry-run --json
ocean eval batches --trace <trace_id> --limit 10 --json
ocean eval batch <batch_id> --json
```

Each real `ocean eval trace extract` run appends one record to `.ocean/eval/batches/<batch_id>.json` (append-only; an existing id is never overwritten). Batch records carry `trace_id` and the model usage / skipped-anchor / result counters. `batch.model.source` records where the model came from (`cli` / `task` / `setting` / `default`), so `ocean eval compare` can explain why two runs used different models. `ocean eval batches` lists them newest-first; `ocean eval batch` shows one record. Promote success writes the candidate back with `status=promoted`, `promotedAt`, and `assetRef`; the review snapshot provenance records `candidate_id` / `trace_id` / `anchor_id` / `actor`.

## Web Mode (Personal, Local)

Without changing a line of `electron/launch.cjs`, a plain node process loads the same 91 IPC handlers and serves the browser over HTTP + SSE.

```bash
pnpm web:build   # build the frontend (= pnpm build)
pnpm web:serve   # start http://127.0.0.1:8787 manually (dist/ + API + SSE)
pnpm web:dev     # dev mode: vite(5273) + API(8787), hot reload on frontend changes
```

You can also toggle hosting from the desktop app (Settings > General > Web Access). The toggle and a manual `pnpm web:serve` share port 8787 -- never enable both at once.

Persistence: normal web startup calls `installWebApi()` (`src/main.tsx`), which injects `window.electronAPI` when a host is present. `loadAppConfig` / `saveAppConfig` therefore go through `POST /api/ipc/...` and read/write the host process's `flow-editor-config.json` (`app.getPath('userData')`; shared with the desktop install unless `OCEAN_USER_DATA` overrides it). The interface language is project-scoped instead: it lives in `<project>/.ocean/setting/general.json` (`language`), is written with read-merge-write so `webServerEnabled`, `reference.graphDepth`, and unknown keys survive, and falls back to `zh-CN` when no project is open or the value is missing/invalid. The `localStorage['flow-editor-app-config']` branch in `src/utils/storage.ts` is only a fallback for static or test contexts where no host injects `window.electronAPI`; normal `pnpm web:serve` / `pnpm web:dev` do not use it.

Auth: the server rejects every `/api/*` and `/api/events` request without a matching token; static pages are open. On a normal `pnpm web:serve` the token is random per start and injected only into the served HTML (`window.__OCEAN_WEB_TOKEN__`), so the browser shell picks it up automatically. Scripts calling the API directly must pin it: `OCEAN_WEB_TOKEN=<value> pnpm web:serve`, then send it as `x-ocean-token: <value>` (or `?token=<value>` for SSE).

`pnpm web:dev` serves the page from vite (5273) instead, where there is no HTML injection point. It therefore goes through `scripts/dev-web.mjs`, which generates a fresh random token on every start and hands the same value to both processes: `OCEAN_WEB_TOKEN` for the server, and `VITE_OCEAN_WEB_TOKEN` for vite, which exposes it to the browser shell as `import.meta.env.VITE_OCEAN_WEB_TOKEN`. The dev token is never a fixed constant, and the build never carries it: `vite.config` drops a stray `VITE_OCEAN_WEB_TOKEN` from the build environment and defines it as an empty string, so it cannot reach `dist/`. Token resolution order is `window.__OCEAN_WEB_TOKEN__` then that dev value, so production behavior is unchanged. The server binds to `127.0.0.1` only: strictly for personal local use; do not expose it to the public internet.

## Tech Stack

| Category | Technology | Version |
|----------|-----------|---------|
| Framework | React | 19.2 |
| Language | TypeScript | 5.9 |
| Build Tool | Vite | 5.4 |
| Desktop | Electron | 40.4 |
| App Packaging | electron-builder | 26.7 |
| CLI Build | esbuild | 0.28 |
| Styling | Tailwind CSS | 3.4 |
| Animation | Framer Motion | 12.34 |
| Icons | Lucide React | 0.563 |
| State Management | Zustand | 5.0 |
| Flow Editor | @xyflow/react (React Flow) | 12.10 |
| Auto Layout | @dagrejs/dagre | 2.0 |
| Force Graph | D3-force + react-force-graph-2d | 3.0 / 1.29 |
| Code Editor | CodeMirror 6 (@uiw/react-codemirror) | 4.25 |
| Rich Text Editing | @atomic-editor/editor | 0.6 |
| Markdown Rendering | react-markdown + remark-gfm + rehype-highlight | 10.1 |
| Diff View | react-diff-viewer-continued | 4.4 |
| Diagrams | Mermaid | 11.12 |
| Drag & Drop | @dnd-kit | 6.3 / 10.0 |
| Frontmatter | yaml | 2.9 |
| CLI Rendering | internal `electron/source/cli/ui.ts` + get-east-asian-width | 1.7 |
| Testing | Vitest | 2.1 |
| Package Manager | pnpm | 10.19 |

## Getting Started

### Prerequisites

- **Node.js** >= 22 (i18next 27 / react-i18next 18 declare `node >=22`; Node 18 may still build but is outside the dependency support contract)
- **pnpm** >= 8 (recommended: 10.19+)

### Installation

```bash
git clone https://github.com/zhangz1w3nCode/Ocean.git
cd Ocean
pnpm install
```

### Development

```bash
pnpm dev           # start the Vite dev server (web mode, http://localhost:5173)
pnpm electron:dev  # start Electron dev mode (desktop app + hot reload)
```

### Build

```bash
pnpm build          # build web assets (dist/)
pnpm electron:build # build and package the Electron app (includes the ocean CLI)
```

Build outputs:
- **Web**: `dist/`
- **macOS**: `release/` (DMG for Apple Silicon arm64)
- **Windows**: `release/` (NSIS installer for x64)

The packaged CLI lives at `Resources/cli/ocean` inside the app (macOS: `Ocean.app/Contents/Resources/cli/ocean`).

## Project Structure

```
Ocean/
├── electron/                    # Electron main process & Node side
│   ├── launch.cjs               # Main process entry (91 IPC handlers)
│   ├── preload.dev.cjs          # Preload script (exposes electronAPI)
│   ├── bin/ocean.ts             # ocean CLI entry
│   ├── core/                    # CLI core logic
│   │   ├── executor.ts          # Workflow execution engine
│   │   ├── artifact_query.ts    # Artifact queries (versioning / diff / timeline)
│   │   ├── llm_review.ts        # LLM artifact review
│   │   ├── taskStore.cjs        # Shared task storage (GUI & CLI)
│   │   └── …                    # workflow / knowledge / node / resource / agent / skill / task
│   ├── server/                  # Web mode (HTTP + SSE, reuses IPC handlers)
│   └── tools/                   # Agent tool adapters (bash / read / write / edit)
├── src/
│   ├── pages/                   # 16 pages: assets ×6, knowledge ×3, workflows ×2, task library, flow editor, settings ×2, project selection
│   ├── components/              # agent / flow / knowledge / layout / node / resource / settings / skill / tasks / ui / workflow
│   ├── hooks/                   # useAgentLoop / useAgenticExecutor / useKnowledgeGraph / useReferenceItems
│   ├── services/                # llmService (9 providers, IPC to main process) / agentLoopService
│   ├── stores/                  # Zustand state (13 stores)
│   ├── types/                   # TypeScript types
│   └── utils/                   # Utilities (storage, asset source, workflow generation, graph parsing)
├── assets/                      # README images (logo, screenshots)
├── build/                       # Build assets (app icons)
└── package.json · vite.config.ts · tailwind.config.ts · tsconfig.json
```

## Data Storage

All data is stored as plain Markdown files (with optional YAML Frontmatter) inside the project directory:

```
your-project/
├── .ocean/                      # Asset root (six review-managed kinds use .ocean/.git)
│   ├── agents/                  # Agent definitions (*.md; pi/claude/codex YAML blocks)
│   ├── skills/                  # Skill packages (directory per skill)
│   ├── knowledges/              # Knowledge entries (*.md)
│   ├── nodes/                   # Node definitions (*.md)
│   ├── resources/               # Resource files (*.md)
│   ├── workflows/               # Workflow definitions
│   │   └── workflow-name/
│   │       ├── WORKFLOW.md      # Generated workflow document
│   │       ├── meta-data/
│   │       │   └── flow.json    # Graph structure (nodes & edges)
│   │       ├── nodes/           # Local nodes (local type)
│   │       └── instance/        # Instances (one directory per instance)
│   │           └── {instance-id}/
│   │               ├── instance.md  # Snapshot of WORKFLOW.md
│   │               ├── status.json  # Execution state (authoritative source)
│   │               ├── process.md   # Human-readable execution trace
│   │               ├── context.md   # Stashed context
│   │               ├── trace/
│   │               │   └── trace.jsonl   # Structured trace log
│   │               └── artifacts/
│   │                   └── {node}/{invoke}/v{N}/detail.md   # Versioned artifacts
│   ├── tasks/                   # Task library
│   ├── traces/                  # Traces (meta.json + events.jsonl + anchors.jsonl per trace)
│   ├── candidates/              # Extracted candidates (one <candidate_id>.json per candidate)
│   ├── eval/                    # Eval ledgers (batches/<batch_id>.json)
│   ├── setting/                 # Project settings (general.json, optional anchors.json / extract.json)
│   └── asset-root.json          # Source selection: claude | pi | codex
```

The six review-managed kinds are `agents`, `skills`, `knowledges`, `nodes`, `resources`, and `workflows`. `tasks/` and `codebases/` are runtime directories, and `asset-root.json` is project configuration; they are not part of the review-managed set.

Each asset is a standard Markdown file with optional YAML Frontmatter metadata: version it with Git, edit it with any text editor.

## License

[MIT](./LICENSE)
