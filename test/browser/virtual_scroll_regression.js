export const ROW_COUNT = 2_000_000;

// 三列按下标生成，沿用数表的数据格式，不为每行提前分配字符串。
export function virtualTableData(length) {
    const column = factor => new Proxy([], {
        get(target, key) {
            if (key === "length") {
                return length;
            }
            if (typeof key === "string" && /^\d+$/u.test(key) && Number(key) < length) {
                return String(Number(key) * factor);
            }
            return Reflect.get(target, key);
        }
    });
    return {result: {varList: column(1), f: column(2), g: column(3)}, onlyFuncG: false};
}

const afterFrames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

// 浏览器和 Node 共用数据、跳转顺序及观测点。Node 用可控的帧队列驱动同一个渲染器。
export function loadVirtualScrollTest(renderer, settle = afterFrames) {
    renderer.load(virtualTableData(ROW_COUNT), ROW_COUNT, {remeasure: true, resetScroll: true});
    const {container} = renderer;
    const metrics = () => {
        const m = renderer.getMetrics();
        const actualScrollHeight = container.scrollHeight;
        const topSpacer = container.children[0];
        return {
            ...m, actualScrollHeight, heightDiff: actualScrollHeight - m.physicalHeight,
            spacerTopMargin: parseFloat(topSpacer.style.marginTop || "0")
        };
    };
    const behavior = smooth => smooth ? "smooth" : "auto";
    const jump = (index, smooth = false, block = "start") =>
        renderer.scrollToIndex(index, {behavior: behavior(smooth), block});
    const top = smooth => renderer.scrollToTop({behavior: behavior(smooth)});
    const bottom = smooth => renderer.scrollToBottom({behavior: behavior(smooth)});

    async function runCheck() {
        const rows = [];
        for (const [position, target, move = jump] of [
            ["top", 0, () => top()],
            ["middle", ROW_COUNT / 2],
            ["near bottom", ROW_COUNT - 50],
            ["bottom", ROW_COUNT - 1, () => bottom()]
        ]) {
            move(target);
            await settle();
            const m = metrics();
            // 缓冲区中的目标可能完全落在视口外，单独检查真实行框与视口是否相交。
            const viewport = container.getBoundingClientRect();
            let visible = false;
            const mounted = renderer.applyToItem(target, row => {
                const rect = row.getBoundingClientRect();
                visible = rect.bottom > viewport.top && rect.top < viewport.bottom;
            });
            rows.push({
                position, target, mounted, visible, startIndex: m.startIndex, endIndex: m.endIndex,
                renderedCount: m.renderedCount, scrollTop: m.scrollTop, physicalHeight: m.physicalHeight,
                actualScrollHeight: m.actualScrollHeight, heightDiff: m.heightDiff,
                spacerTop: m.spacerTop, spacerTopMargin: m.spacerTopMargin, spacerBottom: m.spacerBottom
            });
        }
        return rows;
    }
    return {renderer, metrics, jump, top, bottom, runCheck};
}

/** 在原始数表页面保留手动拖动、定位和平滑滚动入口。 */
export async function startVirtualScrollTest() {
    if (PageConfig.currentMode !== "0" || !document.querySelector("#input .InputTip") ||
        localStorage.getItem("currentInput") !== '""' ||
        ["currentMode", "subModes", "screenData"].some(key => localStorage.getItem(key) !== null)) {
        throw new Error("Open a fresh calculator in an isolated browser session.");
    }
    const dispose = () => {
        if (PageConfig.currentMode !== "2_1") {
            return;
        }
        PageControlTools.closePrint();
        PageConfig.currentMode = "0";
        localStorage.removeItem("currentMode");
    };
    try {
        PageControlTools.clickMainCover();
        PageConfig.currentMode = "2_1";
        HtmlTools.getHtml("#main").classList.remove("Input");
        HtmlTools.getHtml("#print_content_2").classList.add("TwoFunc");
        HtmlTools.getHtml("#print_content_2_error").classList.add("NoDisplay");
        await afterFrames();
        return {...loadVirtualScrollTest(PrintManager.printListRenderer), dispose};
    } catch (error) {
        dispose();
        throw error;
    }
}
