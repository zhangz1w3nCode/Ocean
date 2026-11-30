#!/bin/bash
# 建一个最小沙盒项目，供 P2 审核流程 e2e 使用（绝不触碰真实项目目录）
set -e
root="$1"
mkdir -p "$root/.ocean"/{nodes,resources,agents,skills/demo/scripts,knowledges/entities,workflows/demo-wf/meta-data,workflows/demo-wf/instance,tasks}
printf -- '---\nname: 示例节点\ntype: business\ndescription: 沙盒节点\n---\n\n初始正文\n' > "$root/.ocean/nodes/示例节点.md"
printf -- '---\nid: 示例资源-1\ntype: rule\ndescription: 沙盒资源\n---\n\n资源正文\n' > "$root/.ocean/resources/示例资源.md"
printf -- '---\nname: 示例智能体\ndescription: 沙盒智能体\npi:\n  model: haiku\n---\n\n智能体正文\n' > "$root/.ocean/agents/示例智能体.md"
printf -- '---\nname: demo\ndescription: 演示技能\n---\n\n技能正文\n' > "$root/.ocean/skills/demo/SKILL.md"
printf 'export const x = 1\n' > "$root/.ocean/skills/demo/scripts/x.mjs"
printf -- '---\nname: demo\nsummary: 沙盒知识\ntags: [demo]\ndomain: entities\nstatus: validated\n---\n\n知识正文\n' > "$root/.ocean/knowledges/entities/demo.md"
printf -- '---\nname: demo-wf\ndescription: 沙盒工作流\n---\n\n# demo-wf\n' > "$root/.ocean/workflows/demo-wf/WORKFLOW.md"
printf '{\n  "name": "demo-wf",\n  "description": "沙盒工作流",\n  "inputs": [],\n  "outputs": [],\n  "customFields": [],\n  "nodes": [\n    {"id": "start-1", "type": "start", "position": {"x": 200, "y": 250}, "data": {"label": "开始"}},\n    {"id": "end-1", "type": "end", "position": {"x": 500, "y": 250}, "data": {"label": "结束"}}\n  ],\n  "edges": []\n}\n' > "$root/.ocean/workflows/demo-wf/meta-data/flow.json"
printf '{"runtime": true}\n' > "$root/.ocean/workflows/demo-wf/instance/run.json"
printf '# 运行期任务，不应进入资产仓库\n' > "$root/.ocean/tasks/t.md"
echo "$root"
