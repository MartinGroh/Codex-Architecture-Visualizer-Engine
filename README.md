# CAVE

[![CI](https://github.com/MartinGroh/Codex-Architecture-Visualizer-Engine/actions/workflows/ci.yml/badge.svg)](https://github.com/MartinGroh/Codex-Architecture-Visualizer-Engine/actions/workflows/ci.yml)
[![Public readiness](https://github.com/MartinGroh/Codex-Architecture-Visualizer-Engine/actions/workflows/public-readiness.yml/badge.svg)](https://github.com/MartinGroh/Codex-Architecture-Visualizer-Engine/actions/workflows/public-readiness.yml)
[![CodeQL](https://github.com/MartinGroh/Codex-Architecture-Visualizer-Engine/actions/workflows/codeql.yml/badge.svg)](https://github.com/MartinGroh/Codex-Architecture-Visualizer-Engine/actions/workflows/codeql.yml)
[![Secret scan](https://github.com/MartinGroh/Codex-Architecture-Visualizer-Engine/actions/workflows/secret-scan.yml/badge.svg)](https://github.com/MartinGroh/Codex-Architecture-Visualizer-Engine/actions/workflows/secret-scan.yml)
[![Release](https://img.shields.io/github/v/release/MartinGroh/Codex-Architecture-Visualizer-Engine?display_name=tag&sort=semver)](https://github.com/MartinGroh/Codex-Architecture-Visualizer-Engine/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-7157f5.svg)](LICENSE)
[![.NET 10](https://img.shields.io/badge/.NET-10-512BD4.svg)](global.json)
[![React 19](https://img.shields.io/badge/React-19-149ECA.svg)](src/Cave.Ui/package.json)
[![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178C6.svg)](src/Cave.Ui/tsconfig.app.json)

Codex Architecture Visualizer Engine (CAVE) is a local-first map of a software system while Codex is working on it. It keeps semantic architecture, Git changes, agent activity, and explicitly shared conversation as separate evidence, then brings them together in one interactive graph.

> Pre-release source: source review, clean history, and GitHub-generated commit email privacy are recorded in the [public-release checklist](docs/security/PUBLIC_RELEASE_CHECKLIST.md). Binary releases and Codex Plugins Directory publication have separate approval and verification gates.

![CAVE live activity demo](docs/media/hero-live.png)

## What it shows

- Architecture at system, project, namespace, and class levels.
- Exact Git baseline and worktree changes mapped onto architecture nodes.
- Live main-agent and subagent activity without storing prompts, reasoning, commands, or tool results.
- An opt-in public conversation journal containing only user prompts and final replies.
- An embedded Codex MCP App plus a trusted-network browser workspace with exact-task chat and editable engineering intent.
- Selection details, change impact, semantic routes, dark mode, and responsive layouts.
- Shared current goals, agent focus, compact Agent flow, and a portable read-only display API.

[Watch the 37-second overview](docs/media/cave-overview.mp4) · [Watch the 26-second drill-down](docs/media/cave-drilldown.mp4) · [Browse all demo media](docs/wiki/Demo-and-Media.md)

<p>
  <img src="docs/media/architecture-system.png" width="49%" alt="CAVE system architecture projection">
  <img src="docs/media/git-changes.png" width="49%" alt="CAVE Git changes projection">
</p>
<p>
  <img src="docs/media/dark-live.png" width="49%" alt="CAVE live graph in dark mode">
  <img src="docs/media/node-details.png" width="49%" alt="CAVE architecture node details">
</p>

## Try the safe demo

The demo is the fastest path to a useful CAVE screen. It is an explicit composition mode: graph, Git, activity, conversation, and usage providers all return synthetic Atlas data. Demo mode is never selected as a fallback for a failed live provider and does not inspect another repository.

### 1. Install prerequisites

- Windows 10 or 11 and PowerShell 7.
- [.NET SDK 10.0.303](global.json), or a compatible stable 10.0 patch.
- Node.js 24.15 or later in the 24 LTS line, or another version supported by the checked-in frontend toolchain.

### 2. Clone and start

```powershell
git clone https://github.com/MartinGroh/Codex-Architecture-Visualizer-Engine.git
Set-Location './Codex-Architecture-Visualizer-Engine'
pwsh ./scripts/start-demo.ps1
```

CAVE builds both stacks, starts on `http://127.0.0.1:5096`, and opens the generated demo workspace. Press `Ctrl+C` in that terminal to stop it.

For a faster repeat run after a successful build:

```powershell
pwsh ./scripts/start-demo.ps1 -SkipBuild
```

### 3. Explore

1. Switch between **Architecture**, **Live activity**, and **Changes**.
2. Select **System**, **Projects**, **Namespaces**, or **Classes**.
3. Click a card for provenance, inputs, outputs, and activity.
4. Open **Chat** and **Info** to see read-only synthetic demo content.
5. Switch the theme to **Dark**.

## Use CAVE with a real workspace

Real mode additionally requires:

- Codex CLI or the Codex desktop app.
- CodeGraph 1.5.0, preferably its official standalone Windows bundle.
- Python 3.11 or newer for the activity hooks and their tests.

From the CAVE repository root:

```powershell
npm --prefix src/Cave.Ui ci
pwsh ./scripts/install-local-plugin.ps1
pwsh ./scripts/verify.ps1
```

Then start a new Codex task in the repository you want to inspect:

1. Review and trust the installed CAVE hooks in Codex Desktop under Settings → Hooks, or in the Codex CLI with `/hooks`.
2. Run `/cave:init` (or invoke `$cave:init`) once.
3. Run `/cave:open` whenever you want to reopen the live graph.

The installer builds the self-contained MCP App, publishes the .NET host and stdio server, validates the plugin, installs `cave@personal`, and refreshes a stable per-user viewer. The initializer creates only ignored `.codegraph/` and `.cave/` state in the observed workspace.

Run `pwsh ./scripts/install-local-plugin.ps1 -PreflightOnly` to check source metadata and backend selection without building, updating versions, installing plugins or stopping processes. From Codex Desktop, the installer uses its validated `CODEX_CLI_PATH`; a separate CLI installation is unnecessary. See [plugin installation and validation](docs/development/Plugin-Installation.md) for the repository-owned tooling contract and focused checks.

A marketplace registered to another checkout fails closed. Review a proposed local CAVE-only rebind with `-PreflightOnly -ReplaceMarketplaceSource`, then use `-ReplaceMarketplaceSource` for the approved installation.

### Declare Dot work without Codex MCP tools

Dot sessions do not currently load this local Codex plugin's MCP tools or Codex lifecycle hooks. On a computer where CAVE is installed, Dot can explicitly report a task's scope through the installed `server/Cave.Mcp.exe dot-scope` command. Pipe one JSON object to standard input, using the **exact Git checkout or worktree root** and a stable `taskId` for subsequent updates:

```powershell
$caveMcp = '<installed CAVE plugin directory>\server\Cave.Mcp.exe'
@{
    workspacePath = 'C:\Code\Example'
    taskId = 'dashboard-fix-20261112'
    state = 'Active'
    summary = 'Checking the dashboard header'
    files = @('src/Dashboard.cs')
} | ConvertTo-Json -Compress | & $caveMcp dot-scope
```

Send another declaration with the same `taskId` as work changes, then `state = 'Completed'` when done. Active declarations expire after five minutes without fresh evidence. The command records **agent-declared** status only; it does not observe Dot's commands, capture its conversation, attach to a Codex task, or make Codex account usage available. It prints `architectureIndexed = false` and a warning if the exact worktree needs `/cave:init` before its architecture graph is navigable. The activity-only view can still show its declared status. Keep summaries and file paths appropriate for everyone allowed to reach your CAVE viewer.

## Privacy and network boundary

CAVE is local-first, but architecture and activity metadata can still be sensitive.

- Conversation sharing is off by default and must be enabled per workspace.
- Hook activity stores event, agent, phase, and bounded path metadata—not prompt text, replies, commands, tool payloads, or reasoning.
- `.codegraph/`, `.cave/`, generated plugin binaries, captures, and machine catalogs are ignored.
- The browser host has no HTTP authentication. Use it only on loopback or a trusted, restricted network; never publish port `5098` to the internet.
- Browser access can change conversation sharing, queue a message for the exact hook-bound Codex task, run isolated node questions, and edit the semantic workspace. Task identity checks and revision checks protect routing and concurrent edits; they do not authenticate the caller. Restrict access to people authorized for those operations.
- Run `pwsh ./scripts/audit-public-readiness.ps1 -IncludeHistory` before sharing source. Inspect the actual package separately before a binary release.

See [Security](SECURITY.md), the [privacy model](docs/wiki/Security-and-Privacy.md), and the [release checklist](docs/security/PUBLIC_RELEASE_CHECKLIST.md).

The latest source and history assessment is recorded in [Public readiness](docs/release/PUBLIC_READINESS.md).

Changed plugin hooks require review in the Codex client you use. See the integration checks and supported public-chat text formats in [Codex compatibility](docs/design/Codex_Compatibility.md).

## Develop and verify

### Follow agent chats

Open **Agent flow → Graph** to follow a project in **Mind map**, **Org tree**, or left-to-right **Flow**. Graph is the desktop default for a new viewer. The URL records the selected view so a shared link opens that view. **Work bubbles** show each agent’s focus, observed actions, recent shared reply, diagrams, and images on the canvas. Use the count on an agent to collapse or expand its work. **Focus branch on map** in the inspector frames one agent and its work. **Wall** shows the parent task and its subagents in independently scrolling panes.

In the demo, open **CAVE-Demo-Workspace** in **Graph** and select **Read reply** on Kai’s final reply. The map shows an excerpt and word count. The reader opens the exact handoff with its headings, table, log, and diagram. Use **Contents** to jump to a section or select the diagram to enlarge it. Long messages in the wall and workspace conversation have the same reading controls. When a source supplies a shortened message, the reader identifies the captured portion.

Conversation sharing controls this view. **Enable live agent chats** starts sharing newly published messages for the workspace. With sharing off, the graph and wall still show observed activity.

### Agent Flow Light for apps and devices

`GET /api/agent-flow?workspace=<catalog-id>` returns bounded agent status, stable first names, declared focus, and the opt-in shared main goal without loading a semantic graph. Download its portable JSON schema, assets, polling example, and fixed-buffer C client from `GET /api/agent-flow/resources`.

The viewer home opens **Follow agents** on a narrow phone screen. You can also open `/activity?view=follow` directly to see active and recent agents, choose a project, and open or reply to an eligible exact chat. **Full view** opens the complete Agent Flow interface. The separate `/activity/light` page presents the bounded Agent Flow Light feed shared with apps and devices.

See the [Agent Flow Light resource pack](resources/agent-flow-light/README.md) and [STM32N6 integration notes](resources/agent-flow-light/embedded/README.md). Board transport, display wiring, and firmware verification belong to the consuming application.

### Repository checks

```powershell
npm --prefix src/Cave.Ui ci
npm --prefix src/Cave.Ui run lint
npm --prefix src/Cave.Ui run test
npm --prefix src/Cave.Ui run build
dotnet build CAVE.slnx
dotnet test CAVE.slnx --no-build
pwsh ./scripts/audit-public-readiness.ps1
```

The canonical full verification path is:

```powershell
pwsh ./scripts/verify.ps1
```

For frontend hot reload, start the .NET host and Vite separately:

```powershell
npm --prefix src/Cave.Ui run build
dotnet run --project src/Cave.Host -- --Cave:WorkspaceRoot="$PWD"
npm --prefix src/Cave.Ui run dev
```

## Architecture

Dependencies point inward:

```text
UI / Host / MCP
       │
Infrastructure adapters
       │
Application use cases and ports
       │
Domain graph and invariants
```

```text
src/Cave.Domain          stable graph concepts and invariants
src/Cave.Application     use cases and consumer-owned ports
src/Cave.Infrastructure  semantic, Git, activity, and process adapters
src/Cave.Host            ASP.NET Core composition and HTTP/SSE transport
src/Cave.Mcp             Codex stdio MCP composition and app resource
src/Cave.Ui              React/TypeScript visualization
tests/Cave.Tests         backend and host tests
plugins/cave             distributable Codex plugin source
docs                     design, decisions, wiki, release, and security docs
```

Read [Architecture.md](Architecture.md) for CAVE's accepted boundaries and [ArchitectureAndCodeGuidlines.md](ArchitectureAndCodeGuidlines.md) for the reusable, organization-neutral engineering rules. Product intent lives in [the design document](docs/design/Codex_Architecture_Visualizer_Design.md); intentional deviations live under [docs/decisions](docs/decisions).

## Contribute

Start with [CONTRIBUTING.md](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md), and the [Wanted page](WANTED.md). Architectural changes should open a design issue before implementation. Follow [SECURITY.md](SECURITY.md) for confidential vulnerability reporting.

Project decisions follow [GOVERNANCE.md](GOVERNANCE.md). Releases use semantic versioning, a checked-in [VERSION](VERSION), and the process in [docs/release/RELEASE_PROCESS.md](docs/release/RELEASE_PROCESS.md). Publishing to the Codex Plugins Directory remains an explicit human approval step.

## License

CAVE is available under the [MIT License](LICENSE).
