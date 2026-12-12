/**
 * 在全新独立浏览器会话的计算器页面执行。
 * console.table((await import('../test/browser/input_regression.js')).runInputRegressions())
 */
export function runInputRegressions() {
    const input = document.getElementById('input');
    if (PageConfig.currentMode !== '0' || !input.querySelector('.InputTip') ||
        localStorage.getItem('currentInput') !== '""' ||
        ['currentMode', 'subModes', 'screenData'].some(key => localStorage.getItem(key) !== null)) {
        throw new Error('Open a fresh calculator in an isolated browser session.');
    }

    const results = {};
    const modes = {'2_0': 'f', '2_1': 'start', '3': 'a', '4': 'z'};
    try {
        for (const [mode, field] of Object.entries(modes)) {
            PageConfig.currentMode = mode;
            const selected = document.getElementById(`screen_input_${mode}0`);
            if (!selected.classList.contains('ScreenInputsOn') || !input.querySelector('.InputTip')) {
                throw new Error(`Expected an empty ${field} field.`);
            }

            // 点击编辑区的空白处，提示文字本身走另一条事件分发路径。
            input.scrollLeft = input.scrollWidth;
            input.click();
            if (PageConfig.subModes[mode] !== '0' || !selected.classList.contains('ScreenInputsOn')) {
                results[field] = `Unexpected selection: ${PageConfig.subModes[mode]}`;
                continue;
            }
            if (!input.lastElementChild?.classList.contains('InputTip')) {
                results[field] = 'The input hint is missing or misplaced.';
                continue;
            }

            // 提示态下，方向键仍须能够主动切换字段。
            document.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight'}));
            results[field] = PageConfig.subModes[mode] === '1'
                             ? 'passed' : 'ArrowRight did not select the next field.';
        }
    } finally {
        // 入口已确认没有保存的模式或选区，只移除本次验证生成的记录。
        PageConfig.subModes = {'2_0': '0', '2_1': '0', '3': '0', '4': '0'};
        PageConfig.currentMode = '0';
        localStorage.removeItem('subModes');
        localStorage.removeItem('currentMode');
    }
    return results;
}
