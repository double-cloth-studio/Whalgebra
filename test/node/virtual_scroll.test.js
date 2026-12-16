import assert from "node:assert/strict";
import test from "node:test";
import {loadVirtualScrollTest, ROW_COUNT, virtualTableData} from "../browser/virtual_scroll_regression.js";
import {createScrollPage, ROW_HEIGHT} from "./helpers/virtual_scroll.js";

const MAX_HEIGHT = 12_000_000;

function closeTo(actual, expected, label) {
    assert.ok(Math.abs(actual - expected) < 1e-6, `${label}: expected ${expected}, got ${actual}`);
}

test("Virtual scroll compresses only above 12,000,000 px and resets on reload", t => {
    const {renderer, container, settle} = createScrollPage(t);
    const limit = MAX_HEIGHT / ROW_HEIGHT;
    for (const count of [limit - 1, limit, limit + 1, 10]) {
        renderer.load(virtualTableData(count), count);
        const m = renderer.getMetrics();
        const height = count * ROW_HEIGHT;
        const physical = Math.min(MAX_HEIGHT, height);
        assert.equal(m.virtualHeight, height);
        assert.equal(m.physicalHeight, physical);
        assert.equal(m.compressed, height > MAX_HEIGHT);
        assert.equal(m.scrollRatio, (height - container.clientHeight) / (physical - container.clientHeight));
        assert.equal(m.scrollTop, 0);
        renderer.scrollToBottom();
        settle();
        assert.equal(container.scrollTop, physical - container.clientHeight);
        assert.equal(renderer.getMetrics().endIndex, count);
    }
});

test("Two million table rows keep their positions, values and physical height across jumps", async t => {
    const {renderer, container, settle, HtmlTools} = createScrollPage(t);
    const table = loadVirtualScrollTest(renderer, () => {
        settle();
        const m = renderer.getMetrics();
        const rows = container.children.slice(1, -1);
        assert.equal(m.totalCount, ROW_COUNT);
        assert.equal(m.itemHeight, ROW_HEIGHT);
        assert.equal(m.compressed, true);
        assert.equal(m.virtualHeight, ROW_COUNT * ROW_HEIGHT);
        assert.equal(m.renderedCount, m.endIndex - m.startIndex);
        assert.equal(rows.length, m.renderedCount);
        assert.equal(m.userElemCount, rows.length);
        assert.ok(rows.length <= Math.ceil(container.clientHeight / ROW_HEIGHT) + 1 + 2 * m.bufferSize);
        for (const [offset, row] of rows.entries()) {
            const index = m.startIndex + offset;
            const cells = row.children.map(cell => HtmlTools.htmlClassToText(HtmlTools.getClassList(cell.children[0])));
            assert.deepEqual(cells, [String(index), String(2 * index), String(3 * index)], `Row ${index}`);
        }
    });
    const rows = await table.runCheck();
    assert.deepEqual(rows.map(row => row.target), [0, 1_000_000, 1_999_950, 1_999_999]);
    const maxVirtual = ROW_COUNT * ROW_HEIGHT - container.clientHeight;
    const maxPhysical = MAX_HEIGHT - container.clientHeight;
    for (const row of rows) {
        const {position, target, startIndex, endIndex} = row;
        const virtualTop = Math.min(target * ROW_HEIGHT, maxVirtual);
        assert.ok(startIndex <= target && target < endIndex, position);
        assert.ok(row.mounted, `${position}: target not mounted`);
        assert.ok(row.visible, `${position}: target outside viewport`);
        assert.equal(row.physicalHeight, MAX_HEIGHT);
        closeTo(row.heightDiff, 0, `${position} height drift`);
        closeTo(row.scrollTop, virtualTop / maxVirtual * maxPhysical, `${position} scroll offset`);
        closeTo(row.spacerTop - row.scrollTop, startIndex * ROW_HEIGHT - virtualTop, `${position} top spacer`);
        assert.ok(row.spacerBottom >= 0, position);
    }
});

test("Near the bottom, extra buffer rows must fit within the physical scroll range", t => {
    const {renderer, container, settle} = createScrollPage(t);
    const table = loadVirtualScrollTest(renderer, settle);
    // 视口容纳五行，倒数第四行居中时，视口下方仅剩一行，压缩后的空间不足一个行高。
    table.jump(ROW_COUNT - 4, false, "center");
    settle();
    const near = table.metrics();
    assert.equal(near.anchorIndex, ROW_COUNT - 6);
    assert.equal(near.endIndex, ROW_COUNT - 1);
    assert.ok(near.spacerBottom > 0 && near.spacerBottom < ROW_HEIGHT);
    closeTo(near.heightDiff, 0, "Near bottom height drift");

    table.jump(ROW_COUNT - 3, false, "nearest");
    settle();
    assert.equal(container.scrollTop, near.scrollTop);
    table.jump(ROW_COUNT - 1, false, "end");
    settle();
    assert.equal(container.scrollTop, MAX_HEIGHT - container.clientHeight);
    assert.equal(table.metrics().endIndex, ROW_COUNT);
    closeTo(table.metrics().heightDiff, 0, "Bottom height drift");
});

test("Small physical scrolls use a negative top margin without changing the total height", t => {
    const {renderer, container, settle} = createScrollPage(t);
    const table = loadVirtualScrollTest(renderer, settle);
    const ratio = (ROW_COUNT * ROW_HEIGHT - container.clientHeight) / (MAX_HEIGHT - container.clientHeight);
    for (const offset of [1, 2, 0]) {
        container.scrollTop = offset;
        settle();
        const m = table.metrics();
        const expected = offset * (1 - ratio);
        assert.equal(m.startIndex, 0);
        assert.equal(container.children[0].style.height, "0px");
        closeTo(m.spacerTopMargin, expected, "Top margin");
        closeTo(m.spacerTop, expected, "Reported spacer");
        closeTo(m.heightDiff, 0, "Height drift");
    }
});

test("Compressed smooth scrolling reaches the last row and stops on wheel input", t => {
    const {renderer, container, frame, settle} = createScrollPage(t);
    const table = loadVirtualScrollTest(renderer, settle);
    table.bottom(true);
    frame();
    frame();
    const partial = container.scrollTop;
    assert.ok(partial > 0 && partial < MAX_HEIGHT - container.clientHeight);
    assert.equal(table.metrics().isSmoothScrolling, true);
    container.dispatchEvent(new Event("wheel"));
    settle();
    assert.equal(container.scrollTop, partial);
    assert.equal(table.metrics().isSmoothScrolling, false);
    table.bottom(true);
    settle();
    assert.equal(container.scrollTop, MAX_HEIGHT - container.clientHeight);
    assert.equal(table.metrics().endIndex, ROW_COUNT);
    assert.equal(table.metrics().isSmoothScrolling, false);
    table.top(true);
    settle();
    assert.equal(container.scrollTop, 0);
    assert.equal(table.metrics().startIndex, 0);
});
