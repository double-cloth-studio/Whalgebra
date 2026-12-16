import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import {extractScript} from "./calc_core.js";

const html = await readFile(new URL("../../../dist/Whalgebra.html", import.meta.url), "utf8");
const ui = new vm.Script(extractScript(html, "ui_styling_control"), {filename: "ui_styling_control.js"});

// 只模拟数表用到的节点操作。行高固定，滚动高度从已挂载节点和实际写入的占位样式累加。
export const ROW_HEIGHT = 20;

class Element extends EventTarget {
    children = [];
    style = {};
    classList = new Set();

    constructor(tagName) {
        super();
        this.tagName = tagName;
    }

    setAttribute(name, value) {
        this[name === "class" ? "className" : name] = value;
    }

    hasChildNodes() {
        return this.children.length > 0;
    }

    cloneNode() {
        // 采样副本只用于测量固定行高。
        return new Element(this.tagName);
    }

    appendChild(node) {
        this.insertBefore(node, null);
    }

    insertBefore(node, reference) {
        const index = reference ? this.children.indexOf(reference) : this.children.length;
        assert.notEqual(index, -1);
        const nodes = node.tagName ? [node] : node.children.splice(0);
        for (const child of nodes) {
            child.parentNode = this;
        }
        this.children.splice(index, 0, ...nodes);
    }

    remove() {
        if (this.parentNode) {
            const siblings = this.parentNode.children;
            siblings.splice(siblings.indexOf(this), 1);
            this.parentNode = null;
        }
    }

    replaceChildren() {
        for (const child of this.children) {
            child.parentNode = null;
        }
        this.children = [];
    }

    get isConnected() {
        return this.parentNode?.isConnected ?? false;
    }

    get offsetHeight() {
        return this.style.height ? parseFloat(this.style.height) : ROW_HEIGHT;
    }

    get outerHeight() {
        return this.offsetHeight + parseFloat(this.style.marginTop || "0");
    }

    getBoundingClientRect() {
        let top = -this.parentNode.scrollTop;
        for (const row of this.parentNode.children) {
            if (row === this) {
                break;
            }
            top += row.outerHeight;
        }
        return {top, bottom: top + this.offsetHeight};
    }
}

class Container extends Element {
    clientWidth = 240;
    clientHeight = 100;
    scrollTop = 0;

    get isConnected() {
        return true;
    }

    get scrollHeight() {
        return this.children.reduce((height, child) => height + child.outerHeight, 0);
    }

    getBoundingClientRect() {
        return {top: 0, bottom: this.clientHeight};
    }
}

export function createScrollPage(t) {
    const container = new Container("div");
    const frames = new Map();
    let id = 0;
    let time = 0;
    const window = new EventTarget();
    ui.runInNewContext({
        window, console, structuredClone, HTMLElement: Element,
        document: {
            querySelector: selector => selector === "#print_content_2_inner" ? container : null,
            createElement: tag => new Element(tag),
            createDocumentFragment: () => new Element()
        },
        getComputedStyle: node => node.style,
        requestAnimationFrame(callback) {
            frames.set(++id, callback);
            return id;
        },
        cancelAnimationFrame: key => frames.delete(key)
    });
    const renderer = window.PrintManager.printListRenderer;
    t.after(() => renderer.destroy());

    // 每次只派发本帧开始时已排队的回调，避免平滑滚动依赖真实计时器。
    function frame() {
        time += 100;
        for (const [key, callback] of [...frames]) {
            if (frames.delete(key)) {
                callback(time);
            }
        }
    }
    function settle() {
        container.dispatchEvent(new Event("scroll"));
        for (let i = 0; i < 20 && frames.size; i++) {
            frame();
        }
        assert.equal(frames.size, 0, "Animation did not settle");
    }
    return {container, renderer, frame, settle, HtmlTools: window.HtmlTools};
}
