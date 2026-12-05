#!/usr/bin/env node
"use strict";
/*
 * 狗屁不通文章生成器 —— OpenAI Chat Completions 兼容 API 服务
 *
 * 零依赖，只用 Node.js 内置模块（http / fs / path），无需 npm install。
 * 语料来自同目录的 data.json（即 python 版使用的同一份语料）。
 *
 * 启动:
 *   node server.js                # 默认端口 8377
 *   node server.js --port 9000    # 指定端口
 *   set BULLSHIT_PORT=9000 && node server.js   # 环境变量
 *
 * 接口:
 *   GET  /v1/models              模型列表
 *   POST /v1/chat/completions    聊天补全（支持 stream 流式 / 非流式）
 *   GET  /                       服务信息
 *
 * 约定:
 *   - 文章主题取自最后一条 user 消息的文本内容
 *   - 可选参数 max_tokens: 限制生成字数（按 1 token ≈ 1 汉字粗略折算）
 *   - 可选参数 stream: true 时按 SSE (text/event-stream) 逐块输出
 *
 * 测试:
 *   curl http://127.0.0.1:8377/v1/chat/completions ^
 *     -H "Content-Type: application/json" ^
 *     -d "{\"model\":\"bullshit-generator\",\"messages\":[{\"role\":\"user\",\"content\":\"学生会退会\"}],\"max_tokens\":500}"
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

// ---------------------------------------------------------------------------
// 语料加载
// ---------------------------------------------------------------------------

const 数据文件 = path.join(__dirname, "data.json");
let 语料;
try {
    语料 = JSON.parse(fs.readFileSync(数据文件, "utf8"));
} catch (错误) {
    console.error("读取 data.json 失败: " + 错误.message);
    process.exit(1);
}

const 名人名言 = 语料.famous;   // a 代表前面垫话，b 代表后面垫话
const 前面垫话 = 语料.before;
const 后面垫话 = 语料.after;
const 废话 = 语料.bosh;         // 文章主要废话来源，x 为主题占位符

// ---------------------------------------------------------------------------
// 生成逻辑（移植自 自动狗屁不通文章生成器.py）
// ---------------------------------------------------------------------------

const 重复度 = 2; // 语料池复制份数，降低短周期内的重复感

function* 洗牌遍历(列表) {
    const 池 = [];
    for (let i = 0; i < 重复度; i++) 池.push(...列表);
    for (;;) {
        // Fisher-Yates 洗牌
        for (let i = 池.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [池[i], 池[j]] = [池[j], 池[i]];
        }
        for (const 元素 of 池) yield 元素;
    }
}

const 下一句废话 = 洗牌遍历(废话);
const 下一句名人名言 = 洗牌遍历(名人名言);

function 来点名人名言() {
    let xx = 下一句名人名言.next().value;
    xx = xx.replace("a", 前面垫话[Math.floor(Math.random() * 前面垫话.length)]);
    xx = xx.replace("b", 后面垫话[Math.floor(Math.random() * 后面垫话.length)]);
    return xx;
}

function 收尾段落(段落) {
    let s = 段落.replace(/\s+$/, "");
    if (s.length > 0 && !/[。.!！?？]$/.test(s)) s += "。";
    return "　　" + s;
}

function 生成文章(主题, 目标长度) {
    const 段落列表 = [];
    let 章节 = "";
    let 章节长度 = 0;
    let 总长度 = 0;
    // 安全上限：原始算法以"当前段落长度"为终止条件，而语料中大量超短垫话
    // （"那么, " "我认为, " 等）会导致段落数呈重尾分布、偶发爆炸，
    // 这里同时按"总输出字数"截断并加迭代硬上限，保证接口延迟可控。
    let 迭代上限 = 目标长度 * 500 + 50000;
    while (总长度 < 目标长度 && 迭代上限-- > 0) {
        const 随机数 = Math.random() * 100;
        if (随机数 < 5 && 章节.length > 200) {
            // 注意：段落内字符在追加时已计入总长度，此处不可重复累加收尾长度
            段落列表.push(收尾段落(章节));
            章节 = "";
            章节长度 = 0;
        } else if (随机数 < 20) {
            const 句子 = 来点名人名言();
            章节 += 句子;
            章节长度 += 句子.length;
            总长度 += 句子.length;
        } else {
            const 句子 = 下一句废话.next().value;
            章节 += 句子;
            章节长度 += 句子.length;
            总长度 += 句子.length;
        }
    }
    if (章节.trim().length > 0) {
        const 收尾 = 收尾段落(章节);
        段落列表.push(收尾);
    }
    return 段落列表.join("\n\n").split("x").join(主题);
}

// ---------------------------------------------------------------------------
// HTTP 服务
// ---------------------------------------------------------------------------

const 默认模型 = "bullshit-generator";
// 模型容量（/v1/models 返回；DSH/pi-ai 的 discovery 会读取这些字段，
// 见 dsh-llm-pi-ai/src/discovery.ts 的 ListingEntry 容量字段清单）
const 上下文大小 = 1919810;
const 最大输出 = 114514;
const 服务信息 = {
    name: "BullshitGenerator OpenAI-compatible API",
    description: "前 LLM 时代的狗屁不通文章生成器，伪装成 OpenAI Chat Completions 接口",
    version: "1.5.1",
    endpoints: ["GET /v1/models", "POST /v1/chat/completions", "GET|POST /v1/classify"],
    context_window: 上下文大小,
    max_output: 最大输出,
    thinking: {
        request_param: "reasoning_effort（亦兼容 thinking/enable_thinking/chat_template_kwargs）",
        response_field: "reasoning_content",
        budget_chars: { minimal: 1000, low: 1000, medium: 2000, high: 3000, xhigh: 4000, max: 5000 },
    },
    truncation: "所有输出按句截断（保留整句）",
    image_input: "支持多模态图片输入（image_url/image part 与 DSH 文本化图片占位均可）；图片内容完全忽略；只按\"提供主题的那条消息（最后一次有效用户输入）\"的图片数追加 \" [图片]\" 占位",
};

const 跨域头 = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function 发送JSON(res, 状态码, 对象) {
    const 正文 = JSON.stringify(对象, null, 2);
    res.writeHead(状态码, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(正文),
        ...跨域头,
    });
    res.end(正文);
}

function 发送错误(res, 状态码, 消息, 类型) {
    发送JSON(res, 状态码, { error: { message: 消息, type: 类型 || "invalid_request_error", code: 状态码 } });
}

function 读取请求体(req, res, 上限字节, 回调) {
    let 块列表 = [];
    let 长度 = 0;
    let 已超限 = false;
    req.on("data", (chunk) => {
        长度 += chunk.length;
        if (长度 > 上限字节) {
            if (!已超限) {
                已超限 = true;
                发送错误(res, 413, "请求体过大", "request_too_large");
                req.destroy();
            }
            return;
        }
        块列表.push(chunk);
    });
    req.on("end", () => {
        if (已超限) return;
        回调(Buffer.concat(块列表).toString("utf8"));
    });
    req.on("error", () => {});
}

// ---------------------------------------------------------------------------
// 排除"非用户输入"：三层传统算法（不涉及 LLM / NLP）
//
// 事实依据：OpenAI wire format 里区分输入来源的标准信号只有 role。
// 多数 harness（DSH、Claude Code 等）把注入上下文以 user-role 消息送达，
// 内部标记（如 DSH 的 source.kind）在序列化到 wire 时被丢弃
// （已在 dsh-llm-pi-ai 适配器的 serialize/context 源码中核实）。
// 因此用三层互相独立的传统判断组合，任何一层都不依赖特定客户端：
//
//   第 1 层（协议层）  role 白名单：只有 role === "user" 的消息才是候选，
//                      system / developer / assistant / tool 全部排除。
//   第 2 层（结构层）  XML/HTML 风格包装块剥离：人的输入是自由文本，
//                      注入的上下文通常是被 <标签>...</标签> 包裹的结构化内容。
//                      剥离所有配对的包装块（任意标签名、可带属性、支持同名嵌套、
//                      含自闭合标签）；剥离后为空 → 该消息是纯注入，跳过。
//   第 3 层（统计层）  传统特征分类器 判断用户输入()：七组特征加权投票——
//                      长度行数 / 样板词与口语词 / 标记字符残留 / 结构化行占比 /
//                      gzip 压缩率 / 内部重复行占比 / 语气与称谓。
//                      全部是字符串统计与结构检查，无神经网络、无分词模型。
//
// 辅助机制：跨请求"注入历史"（sha256 + LRU，上限 1000 条）。
// harness 每轮会重复注入相同块（技能目录、记忆快照、运行时提醒等），
// 首次被判为注入的内容记下指纹，之后再次出现直接跳过，不再消耗分类预算。
//
// 兜底链：没有任何消息被分类为用户输入时，退回"最后一条剥离后非空的
// user 消息"，再退回默认主题——保证主题永不为空。
//
// 调试：BULLSHIT_DEBUG=1 启动可看到每条消息的判定过程；
//       GET /v1/classify?text=... 或 node server.js --classify "文本" 可单独试分类。
// ---------------------------------------------------------------------------

const 调试模式 = process.env.BULLSHIT_DEBUG === "1";
function 调试日志(...项目) {
    if (调试模式) console.error("[bullshit-debug]", ...项目);
}

// ---- 第 2 层：XML/HTML 风格包装块剥离 --------------------------------------

// 同名标签配对（反向引用 \1 保证开闭一致），非贪婪，多轮由内向外剥 nesting
const 包装块正则 = /<([A-Za-z][A-Za-z0-9_-]*)(?:\s[^<>]*)?>([\s\S]*?)<\/\1>/g;
const 自闭合正则 = /<[A-Za-z][A-Za-z0-9_-]*(?:\s[^<>]*)?\/>/g;

function 剥离包装块(文本) {
    if (typeof 文本 !== "string" || 文本.length === 0) return "";
    let 结果 = 文本;
    for (let pass = 0; pass < 16; pass++) {
        const 下一个 = 结果.replace(包装块正则, " ").replace(自闭合正则, " ");
        if (下一个 === 结果) break;
        结果 = 下一个;
    }
    return 结果.replace(/[ \t]{2,}/g, " ").trim();
}

// ---- 第 3 层：传统特征分类器 ------------------------------------------------

// 注入样板词（harness  Boilerplate；小写包含匹配）
const 注入词表 = [
    "system-reminder", "reminder", "important", "note:", "context", "instruct",
    "you are", "the user", "available", "skill", "catalog", "snapshot",
    "time sampled", "priority", "scope=", "session", "workspace", "memory",
    "archive", "todo", "rrule", "dtstart", "http://", "https://", "c:\\",
    "/home/", "@deepseek", "dsh", "harness", "plugin", "tool", "api",
    "json", "yaml", "uuid", "sha256", "base64", "the following", "described",
    "provided", "attached", "fixture", "operator", "permission", "configuration",
    "environment", "subagent", "preset", "bundle", "manifest", "llm", "nlp",
    // 中文注入样板词：只收歧义小的（"记忆/会话/日志/上下文/分支"等用户也常说的词不收）
    "系统提示", "注入上下文", "待确认队列", "自动盖时间戳", "技能工具", "记忆条目",
];

// 口语/对话词（人在聊天框里打字的习惯）
const 用户词表 = [
    "帮我", "给我", "试试", "看下", "看看", "请教", "请问", "怎么", "为什么",
    "如何", "能不能", "可不可以", "是不是", "对不对", "麻烦", "记得", "别忘",
    "继续", "不对", "好的", "可以", "谢谢", "感谢", "哈哈", "嘿嘿", "一下",
    "啥", "咋", "弄", "搞", "改下", "重写", "再来", "吗", "吧", "呢", "？", "?",
];

function 结构化行占比(文本) {
    const 行 = 文本.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (行.length === 0) return 0;
    let 结构行 = 0;
    for (const l of 行) {
        const t = l.trim();
        if (/^([-*+>|#`]|\d+[.、)]|\[|<|•|─|━|=|·)/.test(t) || /^\s{2,}\S/.test(l) || /[:：]\s*$/.test(t)) 结构行++;
    }
    return 结构行 / 行.length;
}

function 重复行占比(文本) {
    const 行 = 文本.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 3);
    if (行.length < 4) return 0;
    return 1 - new Set(行).size / 行.length;
}

function 压缩率(文本) {
    const 字节 = Buffer.byteLength(文本, "utf8");
    if (字节 < 96) return 1; // 太短，压缩率无意义
    return zlib.gzipSync(Buffer.from(文本, "utf8")).length / 字节;
}

function 词频命中(文本, 词表) {
    const 低 = 文本.toLowerCase();
    let n = 0;
    for (const w of 词表) if (低.includes(w.toLowerCase())) n++;
    return n;
}

// 七组特征加权投票。score >= 阈值 → 判定为"用户输入"。
// 返回 { 用户输入, score, 理由 }，理由供 /v1/classify 调试端点展示。
function 判断用户输入(文本) {
    const t = (文本 || "").trim();
    if (t.length === 0) return { 用户输入: false, score: -99, 理由: ["空文本"] };

    const 行数 = t.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
    const 注入命中 = 词频命中(t, 注入词表);
    const 用户命中 = 词频命中(t, 用户词表);

    let score = 0;
    const 理由 = [];

    // A. 长度与行数：人打的话通常短；注入块通常长或多行
    if (t.length <= 120 && 行数 <= 2) {
        const 加成分 = 注入命中 === 0 ? 2 : 0.5;
        score += 加成分;
        理由.push("短文本(+" + 加成分 + ")");
    } else if (t.length > 1200) {
        score -= 2;
        理由.push("超长(-2)");
    } else if (行数 > 8) {
        score -= 1;
        理由.push("多行(-1)");
    }

    // B. 词汇：注入样板词 vs 口语对话词
    const 词汇差 = (用户命中 - 注入命中) * 0.6;
    score += 词汇差;
    if (词汇差 !== 0) 理由.push("词汇差" + (词汇差 > 0 ? "+" : "") + 词汇差.toFixed(1) + "(用户" + 用户命中 + "/注入" + 注入命中 + ")");

    // C. 标记字符残留：剥离包装块后仍残留大量 < > / → 结构化内容
    const 标记残留 = (t.match(/[<>]/g) || []).length / t.length;
    if (标记残留 > 0.03) {
        score -= 2;
        理由.push("标记字符多(-2)");
    }

    // D. 结构化行占比：列表/标题/表格/缩进等排版行多 → 注入
    const 结构占比 = 结构化行占比(t);
    if (结构占比 > 0.5) {
        score -= 1.5;
        理由.push("结构化行多(-1.5)");
    }

    // E. gzip 压缩率：样板文本压缩率高，自然语言压缩率低
    if (t.length >= 150) {
        const r = 压缩率(t);
        if (r < 0.35) {
            score -= 1.5;
            理由.push("压缩率高" + r.toFixed(2) + "(-1.5)");
        } else if (r > 0.75) {
            score += 1;
            理由.push("压缩率低" + r.toFixed(2) + "(+1)");
        }
    }

    // F. 内部重复行：harness 重复注入同一内容
    const 重复 = 重复行占比(t);
    if (重复 > 0.3) {
        score -= 1.5;
        理由.push("重复行多(-1.5)");
    }

    // G. 语气与称谓：第二人称请求/疑问/语气词 → 人；陈述式开头 → 注入
    if (/(帮我|给我|请你|麻烦|帮忙)/.test(t) || /[？?]$/.test(t) || /(吗|吧|呢)[？?！!。～~]*$/.test(t)) {
        score += 1.5;
        理由.push("对话语气(+1.5)");
    }
    if (/^(以下是|注意[：:]|说明[：:]|描述[：:]|该文件|本条目|The following|Note:|IMPORTANT|Reminder|Context|You are)/i.test(t)) {
        score -= 1;
        理由.push("陈述式开头(-1)");
    }

    const 阈值 = 0.5;
    return { 用户输入: score >= 阈值, score: Math.round(score * 100) / 100, 理由 };
}

// ---- 跨请求注入历史（sha256 + LRU）------------------------------------------

const 注入历史 = new Map(); // sha256(剥离后文本) → true；harness 每轮重复注入的块

function 文本指纹(文本) {
    return crypto.createHash("sha256").update(文本, "utf8").digest("hex");
}

function 记录注入(文本) {
    注入历史.set(文本指纹(文本), true);
    while (注入历史.size > 1000) {
        注入历史.delete(注入历史.keys().next().value);
    }
}

function 是既知注入(文本) {
    return 注入历史.has(文本指纹(文本));
}

// ---- 主题提取 ----------------------------------------------------------------

// wire 文本中的图片承载片段（DSH pi-ai 的纯文本占位 / 超限占位），常与用户文字
// 拼在同一条文本里（同源 text part 直接拼接），需要剥离出去并计入图片数量
const 图片占位正则 = [
    /\[image omitted because this model accepts text only;[^\]]*\]/g,
    /\[image omitted to fit request image limits;[^\]]*\]/g,
];

// wire 上作为图片附属信息的 handle 文本（独立 text part 形态）：
//   Image "name.png" (sha256:…); request preview 94x81px. It may be resized …
const 图片handle正则 = /^Image [^\n]*; request preview \d+x\d+px\.[\s\S]*$/;

// 读取一条 OpenAI 消息：返回 { 文本, 图片数 }。
// 图片内容一律忽略（不 OCR、不解码），只统计数量用于主题占位；
// 同时剥离 wire 上图片承载文本，避免它们混进用户文本污染主题/分类。
function 消息转文本与图片(m) {
    if (!m) return { 文本: "", 图片数: 0 };
    let 图片数 = 0;
    const 收文本 = (原始) => {
        let 文本 = 原始;
        for (const 正则 of 图片占位正则) {
            文本 = 文本.replace(正则, () => {
                图片数++;
                return " ";
            });
        }
        return 文本;
    };
    if (typeof m.content === "string") {
        return { 文本: 收文本(m.content), 图片数 };
    }
    if (Array.isArray(m.content)) {
        const 片段 = [];
        for (const part of m.content) {
            if (!part || typeof part !== "object") continue;
            if (part.type === "text" && typeof part.text === "string") {
                if (图片handle正则.test(part.text.trim())) {
                    // 图片 handle 文本只是 image part 的附属信息：仅剥离，不计数
                    // （避免与同一条消息里的 image part 重复计数）
                    continue;
                }
                片段.push(收文本(part.text));
                continue;
            }
            if (
                part.type === "image_url" ||
                part.type === "image" ||
                part.type === "input_image" ||
                part.image_url !== undefined ||
                part.image !== undefined
            ) {
                图片数++;
            }
        }
        return { 文本: 片段.join("\n"), 图片数 };
    }
    return { 文本: "", 图片数 };
}

// 把一条 OpenAI 消息的 content 提取为纯文本（保留导出，兼容旧调用）
function 消息转文本(m) {
    return 消息转文本与图片(m).文本;
}

function 取首行(文本) {
    const 首行 = 文本.split(/\r?\n/)[0].trim();
    return 首行.length > 0 ? 按句截断(首行, 200) : "一天掉多少根头发";
}

// 从 OpenAI 消息数组中提取文章主题文本。
// 三层过滤见上方注释；这里负责编排：role 白名单 → 剥包装块 → 分类器 → 兜底链。
// 返回 { 主题, 消息索引 }：消息索引 = 提供主题的那条 user 消息（-1 表示没有）。
function 提取主题文本(messages) {
    if (!Array.isArray(messages)) return { 主题: null, 消息索引: -1 };
    let 兜底 = null; // { 文本, 索引 }：最后一条剥离后非空的 user 消息（兜底用）
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (!m || m.role !== "user") continue; // 第 1 层：role 白名单
        const 原文 = 消息转文本与图片(m).文本;
        const 剥离后 = 剥离包装块(原文); // 第 2 层：包装块剥离
        if (剥离后.length === 0) {
            调试日志("msg[" + i + "] 纯注入（剥离后为空），跳过");
            continue;
        }
        if (兜底 === null) 兜底 = { 文本: 剥离后, 索引: i };
        if (是既知注入(剥离后)) {
            调试日志("msg[" + i + "] 命中注入历史指纹，跳过");
            continue;
        }
        const 判定 = 判断用户输入(剥离后); // 第 3 层：传统特征分类
        调试日志("msg[" + i + "] score=" + 判定.score + " 用户输入=" + 判定.用户输入 + " [" + 判定.理由.join(", ") + "] head=" + 剥离后.slice(0, 40));
        if (判定.用户输入) return { 主题: 取首行(剥离后), 消息索引: i };
        if (判定.score < 0) 记录注入(剥离后); // 明显注入 → 记指纹，下轮直接跳过
    }
    if (兜底 !== null) {
        调试日志("无消息通过分类，使用兜底候选: " + 兜底.文本.slice(0, 40));
        return { 主题: 取首行(兜底.文本), 消息索引: 兜底.索引 };
    }
    return { 主题: null, 消息索引: -1 };
}

// 对外入口：先走三层过滤拿文本主题，再按图片数量追加 " [图片]" 占位。
// 图片只贡献占位符，内容完全被忽略；主题为空但有图片时，用默认主题 + 占位。
// 图片统计口径：只统计"提供主题的那条消息"（最后一次有效用户输入），
// 历史消息中的图片不累计——与"最后一次用户输入作为主题"的设计意图一致。
function 提取主题(messages) {
    if (!Array.isArray(messages)) return null;
    const { 主题, 消息索引 } = 提取主题文本(messages);
    let 图片数 = 0;
    if (消息索引 >= 0) {
        图片数 = 消息转文本与图片(messages[消息索引]).图片数;
    } else {
        // 没有任何有效文本输入：退到"最后一条 user 消息"的图片数
        for (let i = messages.length - 1; i >= 0; i--) {
            const m = messages[i];
            if (m && m.role === "user") {
                图片数 = 消息转文本与图片(m).图片数;
                break;
            }
        }
    }
    if (主题 === null) {
        return 图片数 > 0 ? "一天掉多少根头发" + " [图片]".repeat(图片数) : null;
    }
    return 图片数 > 0 ? 主题 + " [图片]".repeat(图片数) : 主题;
}

function 估算词数(文本) {
    // 粗略折算：1 汉字 ≈ 1 token，1 英文单词 ≈ 1 token
    return Math.max(1, Math.ceil((文本 || "").length / 1.5));
}

// ---------------------------------------------------------------------------
// 按句截断：不超上限，且保留整句（在上限范围内切到最后一个句末标点处）
// 句末标点含 。！？…；;.! —— 语料以 ASCII 句点收尾；"1.5" 类小数点可能被误切，属已知代价
// ---------------------------------------------------------------------------

const 句末标点 = /[。！？…；;.!]/;

function 按句截断(文本, 上限) {
    if (typeof 文本 !== "string") return 文本;
    if (文本.length <= 上限) return 文本;
    const 范围 = 文本.slice(0, 上限);
    for (let i = 范围.length - 1; i >= 0; i--) {
        if (句末标点.test(范围[i])) return 范围.slice(0, i + 1);
    }
    return 范围; // 上限内无句末标点 → 原样保留（已在上限内，硬切兜底）
}

// ---------------------------------------------------------------------------
// 思考功能：思考链同样由废话生成器生成，长度随思考强度变化
//
// 请求侧兼容多种客户端约定（见 解析思考预算）；响应侧用 reasoning_content
// 字段（pi-ai openai-completions 优先识别该字段，流式 delta 同名字段）。
// ---------------------------------------------------------------------------

// 思考强度 → 思考字数预算
const 思考档位 = {
    minimal: 1000,
    low: 1000,
    medium: 2000,
    high: 3000,
    xhigh: 4000,
    max: 5000,
};

// 解析思考预算，兼容多种约定：
//   1. reasoning_effort / reasoningEffort —— OpenAI 与 DSH pi-ai 约定
//      （DSH 按模型配置的 reasoningEfforts 把档位映射为 wire 值下发）
//   2. thinking: {type:"enabled"|"disabled", budget_tokens} —— Anthropic 风格
//   3. enable_thinking / chat_template_kwargs.thinking —— Qwen、vLLM 风格
//   未指定 → 0（不思考，向后兼容旧行为）
function 解析思考预算(请求) {
    const 强度 = 请求.reasoning_effort ?? 请求.reasoningEffort;
    if (typeof 强度 === "string" && 强度.length > 0) {
        const 档 = 强度.toLowerCase();
        if (档 === "off" || 档 === "none" || 档 === "disabled") return 0;
        if (思考档位[档] !== undefined) return 思考档位[档];
        return 2000; // 未知档位按 medium 处理
    }
    const 思考 = 请求.thinking;
    if (思考 && typeof 思考 === "object") {
        if (思考.type === "disabled" || 思考.type === "off") return 0;
        if (typeof 思考.budget_tokens === "number" && 思考.budget_tokens > 0) {
            return Math.min(Math.max(Math.floor(思考.budget_tokens), 20), 5000);
        }
        return 2000;
    }
    if (请求.enable_thinking === true) return 2000;
    if (请求.enable_thinking === false) return 0;
    const 模板参数 = 请求.chat_template_kwargs;
    if (模板参数 && typeof 模板参数 === "object" && 模板参数.thinking === true) return 2000;
    return 0;
}

function 流式输出(res, id, 模型, created, 全文, 思考内容) {
    res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        ...跨域头,
    });

    const 块大小 = 8; // 每块 8 个字符，模拟逐 token 输出
    // 输出阶段：思考在前、正文在后（pi-ai 要求 thinking 块先于文本块）
    const 阶段列表 = [];
    if (思考内容 && 思考内容.length > 0) {
        阶段列表.push({ 字段: "reasoning_content", 文本: 思考内容 });
    }
    阶段列表.push({ 字段: "content", 文本: 全文 });
    let 阶段索引 = 0;
    let 位置 = 0;

    // 首块：角色声明
    const 首块 = {
        id, object: "chat.completion.chunk", created, model: 模型,
        choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }],
    };
    res.write("data: " + JSON.stringify(首块) + "\n\n");

    const 定时器 = setInterval(() => {
        if (位置 >= 阶段列表[阶段索引].文本.length) {
            阶段索引++;
            位置 = 0;
            if (阶段索引 >= 阶段列表.length) {
                const 尾块 = {
                    id, object: "chat.completion.chunk", created, model: 模型,
                    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                };
                res.write("data: " + JSON.stringify(尾块) + "\n\n");
                res.write("data: [DONE]\n\n");
                clearInterval(定时器);
                res.end();
                return;
            }
        }
        const 当前阶段 = 阶段列表[阶段索引];
        const 片段 = 当前阶段.文本.slice(位置, 位置 + 块大小);
        位置 += 块大小;
        const delta = {};
        delta[当前阶段.字段] = 片段;
        const 块 = {
            id, object: "chat.completion.chunk", created, model: 模型,
            choices: [{ index: 0, delta, finish_reason: null }],
        };
        res.write("data: " + JSON.stringify(块) + "\n\n");
    }, 20);

    res.on("close", () => clearInterval(定时器));
}

function 处理聊天补全(req, res) {
    读取请求体(req, res, 2 * 1024 * 1024, (正文) => {
        let 请求;
        try {
            请求 = JSON.parse(正文 || "{}");
        } catch (错误) {
            发送错误(res, 400, "请求体不是合法 JSON: " + 错误.message);
            return;
        }
        if (!Array.isArray(请求.messages) || 请求.messages.length === 0) {
            发送错误(res, 400, "messages 字段缺失或为空数组");
            return;
        }

        const 模型 = typeof 请求.model === "string" && 请求.model.length > 0 ? 请求.model : 默认模型;
        const 主题 = 提取主题(请求.messages) || "一天掉多少根头发";

        let 目标长度 = 6000; // 默认与 python 版一致
        if (typeof 请求.max_tokens === "number" && 请求.max_tokens > 0) {
            // 按"最大输出"容量截断（/v1/models 公布的 max_tokens 上限）
            目标长度 = Math.min(Math.max(20, Math.floor(请求.max_tokens)), 最大输出);
        }

        const id = "chatcmpl-" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
        const created = Math.floor(Date.now() / 1000);

        // 思考预算：reasoning_effort 等约定解析（未指定 → 0，不思考）
        const 思考预算 = 解析思考预算(请求);

        let 思考内容 = "";
        let 全文;
        try {
            if (思考预算 > 0) {
                // 思考链同样由废话生成器生成；按句截断保证整句且约在预算附近
                思考内容 = 按句截断(生成文章(主题, 思考预算), 思考预算 + 200);
            }
            // 正文按句截断：不超目标长度，且保留整句
            全文 = 按句截断(生成文章(主题, 目标长度), 目标长度);
        } catch (错误) {
            发送错误(res, 500, "生成失败: " + 错误.message, "server_error");
            return;
        }

        if (请求.stream === true) {
            流式输出(res, id, 模型, created, 全文, 思考内容);
            return;
        }

        // 系统提示词已删除：usage 估算只统计 user 消息
        const 提示词文本 = 请求.messages
            .filter((m) => m && m.role === "user")
            .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content || "")))
            .join("");
        const 提示词token = 估算词数(提示词文本);
        const 思考token = 思考内容.length > 0 ? 估算词数(思考内容) : 0;
        const 补全token = 估算词数(全文) + 思考token; // OpenAI 约定：completion_tokens 含思考 token

        发送JSON(res, 200, {
            id,
            object: "chat.completion",
            created,
            model: 模型,
            choices: [
                {
                    index: 0,
                    message: {
                        role: "assistant",
                        // 思考链（reasoning_content 为 pi-ai/DeepSeek 系约定字段）
                        ...(思考内容.length > 0 ? { reasoning_content: 思考内容 } : {}),
                        content: 全文,
                    },
                    finish_reason: "stop",
                },
            ],
            usage: {
                prompt_tokens: 提示词token,
                completion_tokens: 补全token,
                total_tokens: 提示词token + 补全token,
                ...(思考token > 0 ? { completion_tokens_details: { reasoning_tokens: 思考token } } : {}),
            },
        });
    });
}

const 服务器 = http.createServer((req, res) => {
    const 路径 = (req.url || "/").split("?")[0];

    if (req.method === "OPTIONS") {
        res.writeHead(204, 跨域头);
        res.end();
        return;
    }

    if (req.method === "GET" && 路径 === "/") {
        发送JSON(res, 200, 服务信息);
        return;
    }

    if (req.method === "GET" && 路径 === "/v1/models") {
        发送JSON(res, 200, {
            object: "list",
            data: [
                {
                    id: 默认模型,
                    object: "model",
                    created: 1597332437,
                    owned_by: "suulnnka",
                    permission: [],
                    root: 默认模型,
                    // 容量字段（多别名并列，兼容 DSH/pi-ai discovery 与其他客户端的读取习惯）
                    contextWindow: 上下文大小,
                    context_window: 上下文大小,
                    context_length: 上下文大小,
                    max_input_tokens: 上下文大小,
                    maxTokens: 最大输出,
                    max_output_tokens: 最大输出,
                    max_tokens: 最大输出,
                    maxOutputTokens: 最大输出,
                },
            ],
        });
        return;
    }

    if (req.method === "POST" && 路径 === "/v1/chat/completions") {
        处理聊天补全(req, res);
        return;
    }

    // 分类器调试端点：返回"原文判定 / 剥离包装块后判定"两组结果，便于调参
    if (req.method === "POST" && 路径 === "/v1/classify") {
        读取请求体(req, res, 1024 * 1024, (正文) => {
            let 文本 = "";
            try {
                文本 = JSON.parse(正文 || "{}").text || "";
            } catch (解析错误) {
                文本 = 正文; // 允许直接发纯文本
            }
            发送分类结果(res, 文本);
        });
        return;
    }

    if (req.method === "GET" && 路径 === "/v1/classify") {
        const 查询 = new URL(req.url, "http://localhost").searchParams;
        发送分类结果(res, 查询.get("text") || "");
        return;
    }

    发送错误(res, 404, "未找到路由: " + req.method + " " + 路径 + "（可用: GET /v1/models, POST /v1/chat/completions, GET|POST /v1/classify）", "not_found");
});

function 发送分类结果(res, 文本) {
    const 剥离后 = 剥离包装块(文本);
    发送JSON(res, 200, {
        原文判定: 判断用户输入(文本),
        剥离后判定: 判断用户输入(剥离后),
        剥离后文本预览: 剥离后.slice(0, 300),
        长度: { 原文: 文本.length, 剥离后: 剥离后.length },
    });
}

// ---------------------------------------------------------------------------
// 启动（仅在直接运行时；被 require 时只导出函数，便于测试）
// ---------------------------------------------------------------------------

const 直接运行 = require.main === module;

function 解析端口() {
    const 参数索引 = process.argv.indexOf("--port");
    if (参数索引 !== -1 && process.argv[参数索引 + 1]) {
        const p = parseInt(process.argv[参数索引 + 1], 10);
        if (!isNaN(p) && p > 0 && p < 65536) return p;
    }
    if (process.env.BULLSHIT_PORT) {
        const p = parseInt(process.env.BULLSHIT_PORT, 10);
        if (!isNaN(p) && p > 0 && p < 65536) return p;
    }
    return 8377;
}

// CLI 判定模式：node server.js --classify "文本"（不起服务，直接输出判定）
if (直接运行) {
    const 判定参数索引 = process.argv.indexOf("--classify");
    if (判定参数索引 !== -1 && process.argv[判定参数索引 + 1]) {
        const 文本 = process.argv[判定参数索引 + 1];
        const 剥离后 = 剥离包装块(文本);
        console.log(JSON.stringify({
            原文判定: 判断用户输入(文本),
            剥离后判定: 判断用户输入(剥离后),
            剥离后文本预览: 剥离后.slice(0, 300),
        }, null, 2));
        process.exit(0);
    }
}

if (直接运行) {
    const 端口 = 解析端口();
    服务器.listen(端口, () => {
        console.log("====================================================");
        console.log("  狗屁不通文章生成器 · OpenAI 兼容 API 服务已启动");
        console.log("====================================================");
        console.log("  模型: " + 默认模型);
        console.log("  监听: http://127.0.0.1:" + 端口);
        console.log("  接口: POST http://127.0.0.1:" + 端口 + "/v1/chat/completions");
        console.log("        GET  http://127.0.0.1:" + 端口 + "/v1/models");
        console.log("        GET|POST http://127.0.0.1:" + 端口 + "/v1/classify （分类器调试）");
        console.log("");
        console.log("  在任意 OpenAI 兼容客户端中配置:");
        console.log("    base_url: http://127.0.0.1:" + 端口 + "/v1");
        console.log("    api_key : 随意填（如 sk-bullshit）");
        console.log("    model   : " + 默认模型);
        console.log("");
        console.log("  按 Ctrl+C 停止服务");
    });

    服务器.on("error", (错误) => {
        if (错误.code === "EADDRINUSE") {
            console.error("端口 " + 端口 + " 已被占用，请换一个端口: node server.js --port 其他端口");
        } else {
            console.error("服务错误: " + 错误.message);
        }
        process.exit(1);
    });
}

// 模块导出（供测试/调试）：被 require 时只提供函数，不启动服务
module.exports = { 判断用户输入, 剥离包装块, 提取主题, 消息转文本, 消息转文本与图片, 生成文章, 按句截断, 解析思考预算 };