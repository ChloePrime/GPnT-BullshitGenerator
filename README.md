# 狗屁不通文章生成器
# BullshitGenerator

偶尔需要一些中文文字用于GUI开发时测试文本渲染. __本项目只做这一项, 请勿用于其他任何用途__.
Needs to generate some texts to test if my GUI rendering codes good or not. so I made this.

## 再次声明一下, 本项目生成的文章真的狗屁不通, 只能拿来搞笑, 请不要用于正规用途!
## 再次声明一下, 本项目生成的文章真的狗屁不通, 只能拿来搞笑, 请不要用于正规用途!
## 再次声明一下, 本项目生成的文章真的狗屁不通, 只能拿来搞笑, 请不要用于正规用途!

本项目为python3版本, 还有由suulnnka修改在线版, 使用更加方便:
https://suulnnka.github.io/BullshitGenerator/index.html

# ---- 以上为原作者的 README ----

## OpenAI 兼容 API 服务 (server.js)

把本生成器伪装成一个 OpenAI Chat Completions 接口, 任何 OpenAI 兼容客户端
(OpenAI SDK、LobeChat、ChatBox、one-api 下游等) 都可以直接把它当成一个模型来调用。

**零依赖**: 只用 Node.js 内置模块, 不需要 `npm install`。语料与 python 版共用同一份 `data.json`。

### 启动

```bash
node server.js              # 默认端口 8377
node server.js --port 9000  # 指定端口
```

Windows 用户也可以直接双击 `启动API服务.bat`。

### 接口

| 方法 | 路径 | 说明 |
| ---- | ---- | ---- |
| GET  | `/v1/models`           | 模型列表 |
| POST | `/v1/chat/completions` | 聊天补全, 支持 `stream` 流式 (SSE) 与非流式 |
| GET/POST | `/v1/classify`     | 分类器调试: 判断一段文本是"用户输入"还是"harness 注入" |

### 约定

- 文章主题取自最后一条 `user` 消息的文本内容 (取第一行, 最长 200 字)。
- **系统提示词会被删除**: `system` / `assistant` 消息不参与生成的任何环节, 只有 `user` 消息用于生成废话。
- `max_tokens` 用于限制生成字数 (按 1 token ≈ 1 汉字粗略折算); 缺省约 6000 字, 上限 114514。
- `model` 字段随意填, 服务会原样回显; 缺省为 `bullshit-generator`。
- `/v1/models` 返回模型容量: **上下文 1919810 / 最大输出 114514**, 带多组字段别名
  (`contextWindow` / `context_window` / `context_length` / `max_input_tokens` 与
  `maxTokens` / `max_output_tokens` / `max_tokens` / `maxOutputTokens`),
  DSH (pi-ai discovery) 等客户端会自动读取。

### 排除注入上下文 (三层传统算法, 不涉及 LLM/NLP)

OpenAI wire format 里区分输入来源的标准信号只有 `role`; 多数 harness (DSH、
Claude Code 等) 把注入上下文以 user-role 消息送达, 内部来源标记在序列化时被
丢弃。因此本服务用三层互相独立的传统判断排除非用户输入:

1. **协议层** — role 白名单: 只有 `role === "user"` 的消息才是候选,
   `system` / `developer` / `assistant` / `tool` 全部排除。
2. **结构层** — XML/HTML 风格包装块剥离: 人的输入是自由文本, 注入的上下文
   通常被 `<标签>...</标签>` 包裹。剥离所有配对包装块 (任意标签名、可带属性、
   支持同名嵌套、含自闭合标签); 剥离后为空的消息视为纯注入, 整条跳过。
3. **统计层** — 传统特征分类器: 七组特征加权投票 (长度行数 / 样板词与口语词 /
   标记字符残留 / 结构化行占比 / gzip 压缩率 / 内部重复行占比 / 语气与称谓),
   全部是字符串统计与结构检查。

辅助机制:

- **跨请求注入历史** (sha256 + LRU, 上限 1000 条): harness 每轮重复注入的相同
  块 (技能目录、记忆快照等) 首次判为注入后记指纹, 再次出现直接跳过。
- **兜底链**: 没有任何消息通过分类时, 退回"最后一条剥离后非空的 user 消息",
  再退回默认主题, 保证主题永不为空。

调试:

```bash
BULLSHIT_DEBUG=1 node server.js        # 每条消息的判定过程打到 stderr
curl "http://127.0.0.1:8377/v1/classify?text=..."   # 或 POST {"text":"..."}
node server.js --classify "任意文本"    # 不起服务直接输出判定
```

已知局限: 不带包装标签、且行文完全自然语言化的注入内容, 只能靠统计层特征
区分; 特征冲突时倾向于判为用户输入 (宁多勿漏)。

### 思考功能 (reasoning_content)

思考链同样由废话生成器生成, 长度随思考强度变化:

| reasoning_effort | 思考字数 |
| ---------------- | -------- |
| `low` / `minimal` | 约 1000 字 |
| `medium`          | 约 2000 字 |
| `high`            | 约 3000 字 |
| `xhigh`           | 约 4000 字 |
| `max`             | 约 5000 字 |
| `off` / 未指定    | 不思考 (向后兼容) |

- 请求侧同时兼容 `thinking: {type, budget_tokens}` (Anthropic 风格)、
  `enable_thinking` 与 `chat_template_kwargs.thinking` (Qwen / vLLM 风格)。
- 响应侧: 非流式在 `choices[0].message.reasoning_content`; 流式
  `delta.reasoning_content` 先于 `delta.content` 输出 (pi-ai / DeepSeek 系约定,
  DSH 可直接识别); `usage` 含 `completion_tokens_details.reasoning_tokens`。
- 让 DSH 下发 reasoning_effort: 在 `cordis.patch.yml` 的模型条目下加:

  ```yaml
  reasoningEfforts:
    off: null
    low: low
    medium: medium
    high: high
    xhigh: xhigh
    max: max
  ```

  (profile 配置改动需重启 DSH 生效)

### 按句截断

所有输出 (正文、思考链、主题首行) 的截断一律按句进行: 在上限范围内切到
最后一个句末标点 (。！？…；;.) 处, 保留整句、绝不截半句; 上限内无句末
标点时硬切兜底。

### 图片输入

- 支持 OpenAI 多模态格式: `content` 数组中的
  `{"type":"image_url","image_url":{"url":"data:image/png;base64,..."}}`
  (亦兼容 `{"type":"image"}`、`{"type":"input_image"}` 等变体)。
- **图片内容完全忽略** (不 OCR、不解码); 每张图在主题文本后追加 `" [图片]"` 占位,
  模拟不支持显示图片的环境 (如聊天软件文本化显示图片) 的效果。
- DSH 等 harness 在 wire 上会把图片文本化, 两种形态都能正确识别:
  - 纯文本占位符 `[image omitted because this model accepts text only; …]`
    (模型声明只接受 text 时下发, 可能与用户文字直接粘连) → 剥离并计为一张图;
  - 图片 handle 文本 `Image "name.png" (sha256:…); request preview 94x81px. …`
    (与 `{type:"image",data,mimeType}` part 同时出现) → 仅剥离、不额外计数
    (避免与 image part 重复计数)。
- 例: 文本"学生会退会" + 2 张图 → 主题文本"学生会退会 [图片] [图片]",
  文章正文中会随主题代入出现"学生会退会 [图片] [图片]"字样的句子。
- **图片统计口径**: 只统计"提供主题的那条消息"——即最后一次有效用户输入
  (被判为用户输入、或兜底选中的最后一条非空 user 消息) 中的图片数量;
  历史消息里的图片不累计。若整轮没有任何有效文本输入, 则用"最后一条
  user 消息"的图片数 + 默认主题。
- 仅含图片、无文字的消息 → 使用默认主题 + 占位。
- 图片只影响主题占位, 不参与注入过滤分类 (分类只看剥离后的纯文本)。

### 测试

```bash
curl http://127.0.0.1:8377/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"bullshit-generator","messages":[{"role":"user","content":"学生会退会"}],"max_tokens":500}'
```

### 在 OpenAI 客户端中配置

```text
base_url: http://127.0.0.1:8377/v1
api_key : 随意填 (如 sk-bullshit)
model   : bullshit-generator
```

Python SDK 示例:

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:8377/v1", api_key="***")
resp = client.chat.completions.create(
    model="bullshit-generator",
    messages=[{"role": "user", "content": "学生会退会"}],
    max_tokens=500,
)
print(resp.choices[0].message.content)
```

# ---- 以下为原作者的 README ----

下一步计划:
1. 防止文章过于内容重复
1. 加入更多啰嗦话.
1. 加入马三立<开会迷>里的内容
1. 加入手写体直接渲染出图片的功能(__仅仅用于测试本人的打印机是否工作正常, 请勿做它用__).

----

## 关于Pull requests:

鄙人每个requests都会仔细阅读, 但因近期事情较多, merge未必及时, 毕竟是业余项目, 请大家见谅. 如果未来实在更新不及时, 也欢迎有志之士替代本人继续本项目.

## 关于中文变量名:

平时撸码鄙人是不写中文变量名的, 本项目中的中文变量名只是最开始瞎写的时候边写语料边写代码时懒得切英文输入法了. 不过既然如此就保持吧!

## 关于生成算法

鄙人才疏学浅并不会任何自然语言处理相关算法. 而且目前比较偏爱简单有效的方式达到目的方式. 除非撞到了天花板, 否则暂时不会引入任何神经网络等算法. 不过欢迎任何人另开分支实现更复杂, 效果更好的算法. 不过除非效果拔群, 否则鄙人暂时不会融合.
