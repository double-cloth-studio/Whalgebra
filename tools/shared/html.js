// 拆分和 Pages 构建只解析项目入口的标签。每次扫描独立维护 lastIndex，跳过注释和属性内的尖括号。
export function htmlTagPattern() {
    return /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][\w.:-]*)(?=[\s/>])((?:[^<>"']|"[^"]*"|'[^']*')*)>/giu;
}

export function parseAttributes(source) {
    const attributes = new Map();
    const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu;
    for (const [raw, name, doubleQuoted, singleQuoted, unquoted] of source.matchAll(pattern)) {
        const key = name.toLowerCase();
        if (!attributes.has(key)) {
            attributes.set(key, {raw, value: doubleQuoted ?? singleQuoted ?? unquoted ?? ""});
        }
    }
    return attributes;
}
