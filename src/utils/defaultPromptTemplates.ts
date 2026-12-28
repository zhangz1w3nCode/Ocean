// 内置 Prompt 模板（Settings → Skills / Knowledge 展示与生成共用）。
//
// - zh-CN 是原实现里的原文，逐字保留（有测试锁定，不允许顺手改字）。
// - en-US 是同一模板的英文版：模板本身是产品内置内容，英文界面下不能出现中文。
// - 选择发生在「展示/生成/重置」时按当前界面语言决定；用户保存过的模板文件始终优先，
//   切换语言不会覆盖用户已生成的内容。

import type { AppLanguage } from '../types'

export type BuiltinPromptTemplateKind =
  | 'skill-llm-create'
  | 'skill-agentic-create'
  | 'skill-llm-optimize'
  | 'knowledge-agentic-create'

export const ZH_BUILTIN_PROMPT_TEMPLATES: Record<BuiltinPromptTemplateKind, string> = {
  'skill-llm-create': `## 角色
你是一个专业的技能设计助手。请根据用户提供的描述，生成高质量的技能内容。

## 工作流程
1. 深入理解用户的需求描述
2. 详细设计和构思技能内容
3. 直接输出技能详情

## 技能说明
技能是一个可复用的能力包，可能包含脚本、参考文档、示例等资源。技能内容应清晰描述技能用途、执行步骤、注意事项等。

## 注意事项
- 输出的技能内容必须详细、具体，不可泛泛而谈
- 内容结构要清晰，使用 Markdown 格式
- 包含具体的使用场景和执行步骤
- 如涉及脚本执行，应说明脚本的调用方式

## 输出要求
请直接输出技能的详细内容（Markdown格式），不需要包含名称和描述字段。输出内容应包括：
- 技能说明
- 使用场景
- 执行步骤
- 注意事项
- 相关资源（如有）

用户描述：{{userDescription}}`,
  'skill-agentic-create': `## 角色
你是一个专业的技能设计助手，请根据用户需求生成高质量的技能内容。

## 任务
根据用户描述，生成详细的技能内容。

## 注意事项
- 内容结构要清晰，使用 Markdown 格式
- 提供具体的使用场景和执行步骤
- 如涉及脚本执行，应说明脚本的调用方式

## 输出要求
直接输出技能的详细内容（Markdown格式），不需要包含名称和描述。

用户描述：{{userDescription}}`,
  'skill-llm-optimize': `你是一个专业的AI技能优化助手。请根据用户提供的优化目标，对现有的技能内容进行优化改进。

## 现有技能内容
{{currentContent}}

## 优化目标
{{optimizeTarget}}

## 输出要求
请直接输出优化后的技能内容（Markdown格式），不需要包含名称和描述字段。

## 优化原则
1. 保持原有核心功能和价值
2. 根据优化目标有针对性地改进
3. 结构清晰，表述准确
4. 如有必要，可补充使用场景或注意事项
5. 如涉及脚本执行，说明脚本的调用方式

请直接输出优化后的Markdown内容，不要包含代码块标记。`,
  'knowledge-agentic-create': `## 角色
你是一个专业的知识库文档设计助手，请根据用户需求生成高质量的知识内容。

## 任务
根据用户描述，生成详细的知识文档内容。

## 注意事项
- 内容结构要清晰，使用 Markdown 格式
- 知识文档应包含清晰的分类和标签
- 提供具体的使用场景和相关参考资料
- 可以使用 [[文件名.md|关系]] 格式建立与其他文档的关联

## 输出要求
直接输出知识的详细内容（Markdown格式），不需要包含名称和描述字段。

用户描述：{{userDescription}}`,
}

export const EN_BUILTIN_PROMPT_TEMPLATES: Record<BuiltinPromptTemplateKind, string> = {
  'skill-llm-create': `## Role
You are a professional skill design assistant. Generate high-quality skill content from the user's description.

## Workflow
1. Understand the user's requirements in depth
2. Design and outline the skill content in detail
3. Output the skill details directly

## About skills
A skill is a reusable capability package that may include scripts, reference documents, examples, and other resources. The skill content should clearly describe the skill's purpose, execution steps, and caveats.

## Guidelines
- The output must be detailed and specific, never generic
- Keep the structure clear and use Markdown formatting
- Include concrete usage scenarios and execution steps
- If scripts are involved, explain how to invoke them

## Output requirements
Output the detailed skill content directly (Markdown), without the name and description fields. The output should include:
- Skill description
- Usage scenarios
- Execution steps
- Caveats
- Related resources (if any)

User description: {{userDescription}}`,
  'skill-agentic-create': `## Role
You are a professional skill design assistant. Generate high-quality skill content based on the user's requirements.

## Task
Generate detailed skill content from the user's description.

## Guidelines
- Keep the structure clear and use Markdown formatting
- Provide concrete usage scenarios and execution steps
- If scripts are involved, explain how to invoke them

## Output requirements
Output the detailed skill content directly (Markdown), without the name and description.

User description: {{userDescription}}`,
  'skill-llm-optimize': `You are a professional AI skill optimization assistant. Improve the existing skill content according to the optimization goal provided by the user.

## Current skill content
{{currentContent}}

## Optimization goal
{{optimizeTarget}}

## Output requirements
Output the optimized skill content directly (Markdown), without the name and description fields.

## Optimization principles
1. Preserve the original core functionality and value
2. Improve the content in a targeted way based on the optimization goal
3. Keep the structure clear and the wording precise
4. Add usage scenarios or caveats where necessary
5. If scripts are involved, explain how to invoke them

Output the optimized Markdown content directly, without code fence markers.`,
  'knowledge-agentic-create': `## Role
You are a professional knowledge base document design assistant. Generate high-quality knowledge content based on the user's requirements.

## Task
Generate detailed knowledge document content from the user's description.

## Guidelines
- Keep the structure clear and use Markdown formatting
- The knowledge document should include clear categories and tags
- Provide concrete usage scenarios and related reference material
- Use the [[filename.md|relation]] format to link to other documents

## Output requirements
Output the detailed knowledge content directly (Markdown), without the name and description fields.

User description: {{userDescription}}`,
}

/** 按语言返回内置模板；非 en-US 一律中文原文（与 normalizeLanguage 的回落语义一致）。 */
export const getBuiltinPromptTemplate = (kind: BuiltinPromptTemplateKind, language: AppLanguage | string): string =>
  language === 'en-US' ? EN_BUILTIN_PROMPT_TEMPLATES[kind] : ZH_BUILTIN_PROMPT_TEMPLATES[kind]
