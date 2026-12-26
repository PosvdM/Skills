---
name: slides
description: 制作演讲、宣讲 PPT 或修改已有的 slides 项目时使用。在对话里定好内容后手写 SVG 页面，用 PPT Master 的脚本检查并导出可编辑的 PPTX，不走 PPT Master 的完整流程。
---

# 做 PPT

## 核心

- 多放图少放字
- 不要读 PPT

## 讲稿和页面文字

- 整场像讲故事一样串起来，不交代台下都知道的背景。
- 最打动人的部分要展开讲，不能一页带过。
- 先讲整体，再讲细节。
- 不讲和主线无关的信息。
- 页面文字和讲稿用书面语，按 plain-language 写。页面上不放操作说明，也不放提醒演讲者的话。
- 文字和遮罩不挡住图里的主体。
- 座谈会等正式场合，各页用统一的版式，不逐页换样式。

## 定稿

先看现有材料，再和用户定下受众、时长、主线、逐页大纲（每页讲什么、用哪张图）、配色和字体。只问还缺的信息。缺图时指出哪一页缺什么，和用户商量补图或调整大纲。用户确认后一直做到导出，中间不再停下来确认。

在 Pi Roam 中，新建项目时用 `pi__markdown_documents__document__make` 把大纲写成文档，再用 `pi__things__workspace__open` 打开，方便用户直接修改和批注。批注里没有明确确认时，继续改大纲。修改大纲和开始制作前都重读文档，保留用户改过的地方。

修改已有项目时，先确认用户有没有在 PowerPoint 里改过成品。改过就直接在那份 PPTX 上改，不从项目重新导出，否则会丢掉用户的修改。没改过时，沿用用户确认过的内容和样式，从受影响的步骤继续。增删或调换页面后，按新顺序核对文件名、讲稿和动画。

## 项目和环境

全程用同一个装有 `python-pptx` 的 Python 运行脚本，下文记作 `$PY`。先运行 `"$PY" -c "import pptx"` 确认，缺包时按 PPT Master 的 `requirements.txt` 在虚拟环境中补所需依赖，并把 `PY` 设为该环境的 Python。脚本参数不符时先查本机版本的 `--help`。

只在新建项目时执行 `init`。把 `P` 设为命令输出的项目目录或已有项目的绝对路径。Windows 上写成 `C:/...`，Chrome 打不开 Git Bash 的 `/c/...` 路径。每次调用 `bash` 都重新设置 `PY`、`PM` 和 `P`。

```bash
PY=python3  # Windows 通常用 python
PM="$HOME/.agents/skills/ppt-master"
"$PY" "$PM/scripts/project_manager.py" init "<名字>" --format ppt169 --quick-generate --dir "<父目录>"
P="<实际项目目录>"
```

## 写页面和预览

1. 只读 `$PM/references/shared-standards-core.md` 第 1–4 节，按其中的 SVG 限制手写页面。按放映设备选字体。建 `images/` 存图片，从 SVG 用 `../images/文件名` 引用。
2. 在 `svg_output/` 下按顺序命名，如 `01_封面.svg`。根元素写 `viewBox="0 0 1280 720"`、页面语言 `lang` 和 `data-pptx-page-role`（`cover`、`toc`、`section`、`content` 或 `ending`）。按讲解单元分组，给每个顶层 `<g>` 写页内唯一的 `id` 和对应的 `data-pptx-bounds="x y 宽 高"`。
3. 写完第一页就运行下文的 SVG 检查命令，把 `--stage final` 换成 `--stage first-page`，先解决会影响后续页面的问题。
4. 每写完几页，用本机 Chrome 无头模式逐页截图（路径见记忆里的机器文件），查看图片裁切、文字换行、遮挡和越界。修改后换新文件名重新截图，没生成图片就重试。

```bash
"<Chrome>" --headless=new --disable-gpu --hide-scrollbars --window-size=1280,720 --screenshot="<输出绝对路径.png>" "file://$P/svg_output/01_封面.svg"
```

## 讲稿和动画

在 `notes/total.md` 写讲稿，每页一节，用去掉扩展名的 SVG 文件名作一级标题，如 `# 01_封面`。节与节之间用 `---` 分隔。按演讲顺序通读，核对衔接和预计时长。写完或改稿后拆分，确认每页都有对应的讲稿：

```bash
"$PY" "$PM/scripts/total_md_split.py" "$P"
```

用户要动画或需保留原有动画时：

1. 沿用项目的 `animations.json`。没有时用 `"$PY" "$PM/scripts/animation_config.py" scaffold "$P" --auto-plan` 生成初稿。
2. 按讲稿核对各组的出场顺序和触发方式，运行 `"$PY" "$PM/scripts/animation_config.py" validate "$P"`。导出时去掉 `--no-animations`。

## 录屏和音乐

用户要放录屏或音乐时，导出后用 `python-pptx` 脚本嵌入，把脚本留在项目里。重新导出后要再嵌一次。

- PowerPoint 翻页时会闪回录屏的第一帧。在录屏结尾盖一张最后一帧的定格图。
- 背景音乐要在末页淡出时，让它循环到前一页为止，末页换成单独淡出的音频。

## 检查和交付

```bash
"$PY" "$PM/scripts/svg_quality_checker.py" "$P" --quick-generate --canonical-authoring --stage final --receipt json
"$PY" "$PM/scripts/svg_to_pptx.py" "$P" --quick-generate --with-notes --no-animations
```

- 必须保留 `--receipt json` 写出检查报告。检查通过后再导出；改过 SVG 就重跑最终检查，导出器会核对报告与当前文件是否匹配。
- 确认 `[POSTFLIGHT]` 通过，核对 `[REPORT]` 指向的报告中的页数和备注数。用 `python-pptx` 读回成品，核对页序、图片和讲稿，确认文字可编辑。Windows 上运行自己写的脚本时加 `-X utf8`，否则输出的中文可能是乱码。
- 把本次 `[PPTX]` 指向的成品和 `notes/total.md` 交给用户。Chrome 截图只预览源 SVG，请用户在 PowerPoint 里确认实际放映效果。
