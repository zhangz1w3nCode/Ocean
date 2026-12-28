// Vitest 全局初始化：默认中文。业务组件依赖 i18n 已初始化才能解析 t()；
// 测试断言的是 zh-CN 文案，因此这里固定以 zh-CN 初始化（不影响运行时语言切换）。
import { initI18n } from './index'

void initI18n('zh-CN')
