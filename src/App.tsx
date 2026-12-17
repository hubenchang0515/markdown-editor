import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { render } from "./utils/markdown";
import { Emerald, PALETTE, Sky, Slate, invertColor } from "./common/Color";
import Editor, {type EditorInstance} from "./components/Editor";
import Preview from "./components/Preview";
import Button from "./components/Button";
import debounce from "./utils/debounce";
import QrCodeDialog from "./dialogs/QrCodeDialog";
import { storeFile } from "./utils/db";
import type { Theme } from "./common/Theme";
import Select from "./components/Select";
import ColorPicker from "./components/ColorPicker";
import { DEFAULT_COLORS, THEME_PRESETS } from "./themes";

const THEME_OPTIONS = THEME_PRESETS.map((preset) => ({
    text: preset.name,
    value: preset.id
}));

// URL 中的配色名不区分大小写
function findPaletteColor(value: string | null) {
    if (!value) return null;
    return Object.keys(PALETTE).find((name) => name.toLowerCase() === value.toLowerCase()) ?? null;
}

// URL 中可以使用主题 id 或主题名称
function findTheme(value: string | null) {
    if (!value) return null;
    const id = value.toLowerCase();
    return THEME_PRESETS.find((preset) => preset.id === id || preset.name === value)?.id ?? null;
}

function App() {
    const inputRef = useRef<HTMLInputElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const editorRef = useRef<HTMLDivElement>(null);
    const iframeRef = useRef<HTMLIFrameElement>(null)
    const [width, setWidth] = useState(window.innerWidth);
    const [raw, setRaw] = useState("");
    const [html, setHtml] = useState("");
    const [editor, setEditor] = useState<EditorInstance|null>(null);
    const [openQrCodeDialog, setOpenQrCodeDialog] = useState(false);
    const [theme, setTheme] = useState('default');
    const [dark, setDark] = useState(false);
    const [primaryColor, setPrimaryColor] = useState(DEFAULT_COLORS.primary);
    const [secondaryColor, setSecondaryColor] = useState(DEFAULT_COLORS.secondary);
    const [baseColor, setBaseColor] = useState(DEFAULT_COLORS.base);
    const [readonly, setReadonly] = useState(true);

    // 深色模式下反转三组配色的色阶，浅色背景与深色文字会自动互换
    const colors = useMemo(() => {
        const primary = PALETTE[primaryColor] ?? Slate;
        const secondary = PALETTE[secondaryColor] ?? Slate;
        const base = PALETTE[baseColor] ?? Slate;

        return dark
            ? {
                primary: invertColor(primary),
                secondary: invertColor(secondary),
                base: invertColor(base),
            }
            : { primary, secondary, base };
    }, [dark, primaryColor, secondaryColor, baseColor]);

    // 根据当前样式和配色生成主题
    const currentTheme = useMemo<Theme>(() => {
        const preset = THEME_PRESETS.find((item) => item.id === theme) ?? THEME_PRESETS[0];
        return preset.create(colors.primary, colors.secondary, colors.base);
    }, [theme, colors]);

    // 界面（工具栏、边框、预览背景）跟随深色模式
    const borderColor = dark ? Slate._700 : Slate._200;
    // 空样式不附带任何内联颜色，保持白底以免黑字不可见
    const previewBackground = dark && theme !== 'empty' ? colors.base._50 : '#fff';

    // 消抖
    const update = useCallback(debounce(setRaw, 10), [setRaw]);

    // 渲染
    useEffect(() => {
        render(raw, currentTheme, dark).then(html => setHtml(html));
    }, [raw, currentTheme, dark]);

    // 预览界面自动滚动
    const scrollToLine = useCallback((line:number) => {
        while (line > 0) {
            const target = iframeRef.current?.contentDocument?.querySelector(`.line-${line}`);
            if (target) {
                target?.scrollIntoView();
                break;
            }

            line -= 1;
        }
    }, [editor]);

    // 复制
    const copy = useCallback(() => {
        navigator.clipboard.write([
            new ClipboardItem({
                'text/plain': new Blob([html], {type: 'text/plain'}),
                'text/html': new Blob([html], {type: 'text/html'})
            })
        ]);
    }, [html]);

    // 监听容器宽度
    useEffect(() => {

        const observer = new ResizeObserver(([entry]) => {
            setWidth(entry.contentRect.width);
        });
        observer.observe(containerRef.current!);

        return () => {
            observer.disconnect();
        }
    }, []);

    // 打开文件
    const openFile = useCallback(() => {
        if (!inputRef.current) return;
        inputRef.current.accept = "*";
        inputRef.current.onchange = () => {
            const file = inputRef.current!.files?.[0];
            if (!file) return;

            const reader = new FileReader();
            reader.onloadend = () => {
                editor?.focus();
                editor?.setValue(reader.result as string);
            }
            reader.readAsText(file);
            inputRef.current!.value = '';
        };
        inputRef.current.click();
    }, [editor]);

    // 保存文件
    const saveFile = useCallback(() => {
        const blob = new Blob([raw], { type: 'text/plain;charset=utf-8' });
        const link = document.createElement('a');
        const url = URL.createObjectURL(blob);
        
        link.href = url;
        link.download = 'file.md';
        document.body.appendChild(link);
        link.click();
        
        // 清理
        URL.revokeObjectURL(url);
    }, [raw]);

    // 插入图片
    const insertImage = useCallback(() => {
        if (!inputRef.current) return;
        inputRef.current.accept = "image/*";
        inputRef.current.onchange = () => {
            const file = inputRef.current!.files?.[0];
            if (!file) return;
            storeFile(file).then(res => {
                const url = `IDB:${res.id}`;
                const text = `![${file.name}](${url})\n`
                editor?.focus();
                editor?.trigger('keyboard', 'type', {text: text});
                inputRef.current!.value = '';
            });
        };
        inputRef.current.click();
    }, [editor]);

    // 插入二维码
    const insertQrCode = useCallback((blob?:Blob|null) => {
        setOpenQrCodeDialog(false);
        if (!blob) return;
        const file = new File([blob], 'qrcode.png', {type:blob.type, lastModified: Date.now()});
        storeFile(file).then(res => {
            const url = `IDB:${res.id}`;
            const text = `![${file.name}](${url})\n`
            editor?.focus();
            editor?.trigger('keyboard', 'type', {text: text});
            inputRef.current!.value = '';
        })
    }, [editor]);

    // 粘贴图片
    useEffect(() => {
        const pasteImage = (e: ClipboardEvent) => {
            const items = e.clipboardData?.items;
            if (!items) return;
            for (const item of items) {
                if (item.type.startsWith('image/')) {
                    e.preventDefault();
                    const file = item.getAsFile();
                    if (!file) continue;
                    storeFile(file).then(res => {
                        const url = `IDB:${res.id}`;
                        const text = `![${file.name}](${url})\n`
                        editor?.focus();
                        editor?.trigger('keyboard', 'type', {text: text});
                        inputRef.current!.value = '';
                    })
                }
            }
        }

        window.addEventListener('paste', pasteImage, true);
        return () => {
            window.removeEventListener('paste', pasteImage);
        }
    }, [editor]);

    // Ctrl + S：防手欠
    useEffect(() => {
        const handleKeyDown = (event:KeyboardEvent) => {
            const isCtrlPressed = event.ctrlKey || event.metaKey;
            if (isCtrlPressed && event.key === 's') {
                event.preventDefault();
                event.stopPropagation();
                render(raw, currentTheme, dark).then(html => setHtml(html));
            }
        };

        
        window.addEventListener('keydown', handleKeyDown);
        iframeRef.current?.contentWindow?.addEventListener('keydown', handleKeyDown);
        
        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            iframeRef.current?.contentWindow?.removeEventListener('keydown', handleKeyDown);
        };
    }, [raw, currentTheme, dark]);

    // 初始化
    useEffect(() => {
        // 同时支持查询参数和 hash 参数，hash 优先
        // content、mode(dark|light)、theme、primary、secondary、base
        const params = new URLSearchParams(window.location.search);
        new URLSearchParams(window.location.hash.substring(1)).forEach((value, key) => {
            params.set(key, value);
        });
        const base64md = params.get("content") ?? '';
        if (base64md) {
            setReadonly(true);
            setRaw(decodeURIComponent(atob(base64md)));
        } else {
            setReadonly(false);
        }

        // 支持通过链接分享模式、主题与配色
        const themeId = findTheme(params.get("theme"));
        if (themeId) setTheme(themeId);

        const primary = findPaletteColor(params.get("primary"));
        if (primary) setPrimaryColor(primary);

        const secondary = findPaletteColor(params.get("secondary"));
        if (secondary) setSecondaryColor(secondary);

        const base = findPaletteColor(params.get("base"));
        if (base) setBaseColor(base);

        // mode=dark|light，兼容旧的 dark=1|true
        const mode = (params.get("mode") || params.get("dark"))?.toLowerCase();
        if (mode === "dark" || mode === "1" || mode === "true") {
            setDark(true);
        } else if (mode === "light" || mode === "0" || mode === "false") {
            setDark(false);
        }
    }, []);

    return (
        <div
            style={{
                height: readonly ? 'auto' : '100%', 
                minHeight:'100%',
                width:'100%', 
                display:'flex', 
                flexDirection:'column', 
                background: dark ? Slate._900 : Slate._100, 
                colorScheme: dark ? 'dark' : 'light',
                padding:8, 
                gap:8, 
                boxSizing:'border-box'
            }}
        >
            <nav 
                className="no-print" 
                style={{
                    display:'flex', 
                    flexWrap:'wrap',
                    alignItems:'center',
                    gap:6,
                    width:'100%',
                    maxWidth:'calc(420mm + 8px)',
                    margin:'auto'
                }}
            >
                <input ref={inputRef} type="file" style={{display:'none'}}/>
                <QrCodeDialog open={openQrCodeDialog} onConfirm={insertQrCode} onCancel={()=>setOpenQrCodeDialog(false)}/>
                <div>
                    <span style={{display:readonly?'none':'inline'}}>
                        <Button onClick={openFile}>打开</Button>
                    </span>
                    <Button onClick={saveFile}>保存</Button>
                </div>
                <div style={{display:readonly?'none':'block'}}>
                    <Button color={Emerald} onClick={insertImage}>图片</Button>
                    <Button color={Emerald} onClick={()=>setOpenQrCodeDialog(true)}>二维码</Button>
                </div>
                <div>
                    <Button color={Sky} onClick={copy}>复制</Button>
                    <Button color={Sky} onClick={()=>{iframeRef.current?.contentWindow?.print()}}>打印</Button>
                </div>
                <div style={{display:'flex', marginLeft:'auto', alignItems:'center', gap:6}}>
                    <Button
                        title={dark ? "切换为浅色模式" : "切换为深色模式"}
                        aria-pressed={dark}
                        onClick={() => setDark((value) => !value)}
                    >
                        {dark ? "浅色" : "深色"}
                    </Button>
                    <Select value={theme} options={THEME_OPTIONS} onSelect={(value) => setTheme(value)} dark={dark}/>
                </div>
                {
                    theme !== 'empty' &&
                    <>
                        <ColorPicker label="主色" value={primaryColor} onChange={setPrimaryColor} dark={dark}/>
                        <ColorPicker label="辅色" value={secondaryColor} onChange={setSecondaryColor} dark={dark}/>
                        <ColorPicker label="基色" value={baseColor} onChange={setBaseColor} dark={dark}/>
                        <Button
                            title="恢复默认配色"
                            onClick={() => {
                                setPrimaryColor(DEFAULT_COLORS.primary);
                                setSecondaryColor(DEFAULT_COLORS.secondary);
                                setBaseColor(DEFAULT_COLORS.base);
                            }}
                        >
                            重置
                        </Button>
                    </>
                }
            </nav> 
            <main
                ref={containerRef}
                className="container"
                style={{
                    flex:1, 
                    display:'flex', 
                    flexDirection: width > 960 ? 'row' : 'column',
                    gap:8, 
                    overflow: readonly ? 'visible' : 'hidden',
                    width:'100%',
                    maxWidth:'calc(420mm + 8px)',
                    margin:'auto'
                }}
            >
                {
                    readonly ? <></> :
                    <Editor
                        id="editor"
                        ref={editorRef}
                        className="no-print" 
                        dark={dark}
                        style={{
                            flex:1, 
                            minWidth: 0,
                            minHeight: 0,
                            border: `1px solid ${borderColor}`,
                            maxWidth: '210mm',
                            display: readonly ? 'none' : 'block'
                        }}
                        onInit={(instance) => setEditor(instance)}
                        onEdit={(text) => update(text)}
                        onMove={scrollToLine}
                    />
                }
                
                <Preview
                    id="preview"
                    ref={iframeRef}
                    className="print-root" 
                    autoHeight={readonly}
                    background={previewBackground}
                    style={{
                        flex: readonly ? 'none' : 1, 
                        width: readonly ? '100%' : undefined,
                        boxSizing: 'border-box',
                        minWidth: 0,
                        minHeight: '100%',
                        background: previewBackground, 
                        overflow: readonly ? 'visible' : 'auto', 
                        border: `1px solid ${borderColor}`,
                        overflowX:'hidden',
                        // 限制预览宽度，保持阅读行宽（不再依赖主题的页面级样式）
                        maxWidth: readonly ? '' : '210mm',
                        // 四周留出一点间距，避免内容贴边
                        margin: readonly ? 'auto' : '0',
                        padding: '8px'
                    }} 
                    content={html}
                    onUpdate={() => scrollToLine(editor?.getPosition()?.lineNumber??0)}
                />
            </main>
        </div>
    )
}

export default App
