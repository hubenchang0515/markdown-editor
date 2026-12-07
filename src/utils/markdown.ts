import { Marked, type MarkedExtension, type Token, type Tokens } from "marked";
import type { CSSProperties } from "react";
import type { Theme } from "../common/Theme";
import { highlight } from "./highlight";
import { loadFile } from "./db";

function escapeHTML(text:string) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

/** 转义后写入 HTML 属性值，避免引号或尖括号截断属性 */
function escapeAttribute(text:string) {
    return escapeHTML(text)
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function blobToBase64(file:Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.readAsDataURL(file)
        reader.onload = () => resolve(reader.result as string)
        reader.onerror = reject
    })
}

async function urlToBase64(url:string): Promise<string|null> {
  try {
    // 获取资源
    const response = await fetch(url);
    const blob = await response.blob();
    
    return blobToBase64(blob);
  } catch (error) {
    console.error('转换失败:', error);
    return null;
  }
}

/** Mermaid 首次使用时才动态加载，避免拖慢编辑器启动 */
let mermaidLoader: Promise<typeof import("mermaid")> | null = null;
/** 缓存已渲染的图表，源码未变化时无需重复渲染 */
const mermaidCache = new Map<string, string>();
/** 串行化 Mermaid 渲染，避免全局主题配置互相覆盖 */
let mermaidQueue: Promise<unknown> = Promise.resolve();

function getMermaid() {
    if (!mermaidLoader) {
        mermaidLoader = import("mermaid");
    }
    return mermaidLoader;
}

function hashString(text: string) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
}

function isMermaid(lang?: string) {
    return lang?.trim().split(/\s+/)[0].toLowerCase() === "mermaid";
}

/** Mermaid 代码块在渲染阶段携带的结果 */
interface MermaidToken extends Tokens.Code {
    mermaidSvg?: string;
    mermaidError?: string;
}

async function renderMermaid(source: string, dark: boolean) {
    const cacheKey = `${dark ? "dark" : "light"}:${source}`;
    const cached = mermaidCache.get(cacheKey);
    if (cached) return cached;

    // Mermaid 的主题是全局配置，串行执行避免浅色/深色同时渲染时串色
    const job = mermaidQueue.then(async () => {
        const { default: mermaid } = await getMermaid();
        mermaid.initialize({
            startOnLoad: false,
            // 严格模式会净化图表中的 HTML，避免分享链接中的内容执行脚本
            securityLevel: "strict",
            suppressErrorRendering: true,
            theme: dark ? "dark" : "default",
        });

        const { svg } = await mermaid.render(`mermaid-${hashString(cacheKey)}`, source);
        mermaidCache.set(cacheKey, svg);
        return svg;
    });

    mermaidQueue = job.catch(() => undefined);
    return job;
}

function styleToString(style?: CSSProperties): string {
    if (!style) return "";
    return Object.entries(style)
        .map(([key, value]) => {
        if (value == null) return "";

        const cssKey = key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

        // 数字自动加 px（CSS 特例）
        const rawValue =
            typeof value === "number" ? `${value}px` : String(value);

        // 转义后写入 style="..." 属性，避免字体名等双引号截断属性
        const cssValue = rawValue
            .replace(/&/g, "&amp;")
            .replace(/"/g, "&quot;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;");

        return `${cssKey}: ${cssValue};`;
        })
        .join(" ");
}

function setLineNumber(tokens:Token[], start:number=1) {
    for (const token of tokens) {
        (token as any).line = start;

        if ('tokens' in token) {
            setLineNumber((token as any).tokens, start);
        }

        if ('items' in token) {
            setLineNumber((token as any).items, start);
        }

        if (token.raw?.includes("\n")) {
            const count = (token.raw.match(/\n/g) || []).length;
            start += count;
        }
    }

    return tokens;
}

function createExt(theme?:Theme, dark:boolean = false) {
    const ext: MarkedExtension = {
        gfm: true,
        async: true,
        
        hooks: {
            processAllTokens(tokens) {
                return setLineNumber(tokens);
            }
        },

        async walkTokens(token) {
            // 图片转 base64，以便复制
            if (token.type === "image") {
                const { href } = token as Tokens.Image;
                if (href.startsWith("IDB:")) {
                    const res = await loadFile(href.slice(4));
                    if (res) {
                        token.href = await blobToBase64(res.file);
                    }
                } else {
                    token.href = await urlToBase64(href);
                }
            }

            // Mermaid 图表在 token 阶段渲染为 SVG，渲染失败时保留源码
            if (token.type === "code" && isMermaid((token as Tokens.Code).lang)) {
                const code = token as MermaidToken;
                try {
                    code.mermaidSvg = await renderMermaid(code.text, dark);
                } catch (error) {
                    code.mermaidError = error instanceof Error ? error.message : String(error);
                }
            }
        },

        renderer: {
            heading(token) {
                const content = this.parser.parseInline(token.tokens);
                const id = escapeHTML(content)
                    .replace(/\s+/g, "-")
                    .replace(/"/g, "&quot;")
                    .replace(/'/g, "&#39;");
                const line = (token as any).line;
                switch (token.depth) {
                    case 1: return `<h1 id="${id}" class="line-${line}" style="${styleToString(theme?.h1)}">${content}</h1>`;
                    case 2: return `<h2 id="${id}" class="line-${line}" style="${styleToString(theme?.h2)}">${content}</h2>`;
                    case 3: return `<h3 id="${id}" class="line-${line}" style="${styleToString(theme?.h3)}">${content}</h3>`;
                    case 4: return `<h4 id="${id}" class="line-${line}" style="${styleToString(theme?.h4)}">${content}</h4>`;
                    case 5: return `<h5 id="${id}" class="line-${line}" style="${styleToString(theme?.h5)}">${content}</h5>`;
                    case 6: return `<h6 id="${id}" class="line-${line}" style="${styleToString(theme?.h6)}">${content}</h6>`;
                }
                return `<h${token.depth} id="${id}" class="line-${line}">${content}</h${token.depth}>`;
            },

            paragraph(token) {
                const content = this.parser.parseInline(token.tokens);
                const line = (token as any).line;
                return `<p class="line-${line}" style="${styleToString(theme?.p)}">${content}</p>`;
            },

            strong(token) {
                const content = this.parser.parseInline(token.tokens);
                const line = (token as any).line;
                return `<strong class="line-${line}" style="${styleToString(theme?.strong)}">${content}</strong>`;
            },

            em(token) {
                const content = this.parser.parseInline(token.tokens);
                const line = (token as any).line;
                return `<em class="line-${line}" style="${styleToString(theme?.em)}">${content}</em>`;
            },

            del(token) {
                const content = this.parser.parseInline(token.tokens);
                const line = (token as any).line;
                return `<del class="line-${line}" style="${styleToString(theme?.del)}">${content}</del>`;
            },

            link(token) {
                const content = this.parser.parseInline(token.tokens);
                const line = (token as any).line;
                return `<a class="line-${line}" href="${escapeAttribute(token.href)}" title="${escapeAttribute(token.title ?? token.text)}" target="_blank" style="${styleToString(theme?.a)}">${content}</a>`;
            },

            blockquote(token) {
                const content = this.parser.parse(token.tokens);
                const line = (token as any).line;
                return `<blockquote class="line-${line}" style="${styleToString(theme?.blockquote)}">${content}</blockquote>`;
            },

            image(token) {
                const line = (token as any).line;
                return `<img class="line-${line}" src="${escapeAttribute(token.href)}" title="${escapeAttribute(token.title ?? '')}" alt="${escapeAttribute(token.text)}" style="${styleToString(theme?.img)}"/>`;
            },

            codespan(token) {
                const line = (token as any).line;
                return `<code class="line-${line}" style="${styleToString(theme?.code)}">${escapeHTML(token.text)}</code>`
            },

            code(token) {
                const line = (token as any).line;

                // 已渲染的 Mermaid 图表
                const mermaid = token as MermaidToken;
                const svg = mermaid.mermaidSvg;
                if (svg) {
                    return `<div class="line-${line} mermaid-diagram" style="margin:20px 0;text-align:center;overflow:auto;">${svg}</div>`;
                }

                // 渲染失败时显示错误信息和图表源码，方便定位语法问题
                const error = mermaid.mermaidError;
                if (error !== undefined) {
                    const message = `<p style="margin:0 0 8px;color:#dc2626;font-size:0.875rem;">Mermaid 渲染失败：${escapeHTML(error)}</p>`;
                    return `<div class="line-${line}">${message}<pre class="highlight" style="${styleToString(theme?.pre)}"><code>${escapeHTML(token.text)}</code></pre></div>`;
                }

                // 无语言或未知语言时直接转义，避免代码中的 </> 被当成 HTML 解析
                const code = token.lang ? highlight(token.text, token.lang) : escapeHTML(token.text);
                return `<pre class="line-${line} highlight ${escapeAttribute(token.lang ?? '')}" style="${styleToString(theme?.pre)}"><code>${code}</code></pre>`;
            },

            table(token) {
                const line = (token as any).line;
                return `<table class="line-${line}" style="${styleToString(theme?.table)}"><thead><tr>${token.header.map(head => this.tablecell(head)).join('')}</tr></thead><tbody>${token.rows.map(row => '<tr>' + row.map(cell => this.tablecell(cell)).join('') + '</tr>').join('')}</tbody></table>`;
            },

            tablecell(token) {
                const content = this.parser.parseInline(token.tokens);
                const line = (token as any).line;
                return token.header ? `<th class="line-${line}" style="text-align:${token.align};${styleToString(theme?.th)}">${content}</th>` : `<td style="text-align:${token.align};${styleToString(theme?.td)}">${content}</td>`;
            },

            list(token) {
                const line = (token as any).line;
                if (token.ordered) {
                    return `<ol class="line-${line}" style="${styleToString(theme?.ol)}">${token.items.map(item => this.listitem(item)).join('')}</ol>`
                } else {
                    return `<ul class="line-${line}" style="${styleToString(theme?.ul)}">${token.items.map(item => this.listitem(item)).join('')}</ul>`
                }
            },

            listitem(token) {
                const content = this.parser.parse(token.tokens);
                const line = (token as any).line;
                if (token.loose) {
                    return `<li class="line-${line}" style="${styleToString(theme?.li)}"><p>${content}</p></li>`
                } else {
                    return `<li class="line-${line}" style="${styleToString(theme?.li)}">${content}</li>`
                }
            },

            hr(token) {
                const line = (token as any).line;
                return `<hr class="line-${line}" style="${styleToString(theme?.hr)}"/>`;
            }
        }
    }

    return ext;
}

export async function render(markdown:string, theme?:Theme, dark:boolean = false) {
    const marked = new Marked();
    marked.use(createExt(theme, dark));
    return await marked.parse(markdown, {async:true});
}