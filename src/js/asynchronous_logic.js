/** 初始化并导出 Worker 调度工具。 */
        (function () {
            "use strict";

            /** 封装动态 Worker 的创建、调用、取消与资源清理。 */
            class SyncWorker {
                /**
                 * 底层的 Web Worker 实例。
                 * @type {Worker|null}
                 * @private
                 */
                _worker = null;

                /**
                 * Worker Blob 的临时 URL。
                 * @type {string|null}
                 * @private
                 */
                _workerUrl = null;

                /**
                 * 按任务 ID 记录待处理 Promise 及其超时计时器。
                 * @type {Map<bigint, {resolve: Function, reject: Function, timeoutId: number|null, cancellable: boolean}>}
                 * @private
                 */
                _taskQueue = new Map();

                /**
                 * 下一个任务 ID。
                 * 使用 BigInt 避免长时间运行后超过 Number 安全整数范围而复用 ID。
                 * @type {bigint}
                 * @private
                 */
                _nextTaskId = 0n;

                /**
                 * 构造时注册的可调用函数名。
                 * @type {Set<string>}
                 * @private
                 */
                _callableNames;

                /**
                 * 构造时生成并缓存的 Worker 脚本；重启时复用。
                 * @type {string}
                 * @private
                 */
                _workerCode;

                /**
                 * 创建并初始化 Worker。
                 * @param {object} config - 创建脚本所需的完整配置；构造时固化脚本及可调用函数名。
                 * @param {Object<string, Function>} config.callableFunctions - 暴露给主线程调用的函数映射；键是
                 *   `exec()` 使用的公开名称，值必须是可序列化的函数。启用取消信号时，Worker 在原位置参数末尾追加
                 *   `{isCancelled:function():boolean, throwIfCancelled:function():void}`：前者查询任务取消状态，
                 *   后者在已取消时抛出 `CancellationError`，长循环可在安全检查点主动调用。
                 * @param {Array<{name: string, value: *}>} [config.dependencies=[]] - 按顺序注入 Worker 顶层作用域的
                 *   依赖；`name` 必须是合法且不冲突的 JavaScript 标识符，`value` 可为受支持的类、函数、
                 *   BigInt、数组或普通对象，但不能包含循环引用、DOM 节点或闭包捕获的外部状态。
                 * @param {boolean} [config.injectCancelSignal=false] - 是否追加取消信号。
                 * @throws {Error} 配置或函数定义无效时抛出。
                 */
                constructor(config) {
                    if (!config || typeof config !== 'object' || Array.isArray(config)) {
                        throw new Error('[SyncWorker] config must be a non-null object.');
                    }
                    const {callableFunctions, dependencies = [], injectCancelSignal = false} = config;
                    if (!callableFunctions || typeof callableFunctions !== 'object' || Array.isArray(callableFunctions)) {
                        throw new Error('[SyncWorker] callableFunctions must be a non-empty object.');
                    }
                    const functions = Object.entries(callableFunctions);
                    if (functions.length === 0) {
                        throw new Error('[SyncWorker] callableFunctions must be a non-empty object.');
                    }
                    for (const [name, func] of functions) {
                        if (typeof func !== 'function') {
                            throw new Error(`[SyncWorker] callableFunctions['${name}'] must be a function.`);
                        }
                    }
                    if (!Array.isArray(dependencies)) {
                        throw new Error('[SyncWorker] dependencies must be an array.');
                    }
                    if (typeof injectCancelSignal !== 'boolean') {
                        throw new Error('[SyncWorker] injectCancelSignal must be a boolean.');
                    }

                    this._callableNames = new Set(functions.map(([name]) => name));
                    this._workerCode = this._generateWorkerCode(functions, dependencies, injectCancelSignal);
                    this._init();
                }

                /**
                 * 返回实例的类型标签。
                 *
                 * @readonly
                 * @type {string}
                 */
                get [Symbol.toStringTag]() {
                    return 'SyncWorker';
                }

                /**
                 * 判断 Worker 是否已终止。
                 *
                 * @readonly
                 * @type {boolean}
                 */
                get isTerminated() {
                    return this._worker === null;
                }

                /**
                 * 初始化或重新初始化 Web Worker。
                 *
                 * @private
                 * @returns {void}
                 */
                _init() {
                    // Blob URL 把动态生成的源码交给 Worker；创建失败或终止时必须撤销 URL。
                    const blob = new Blob([this._workerCode], {type: 'application/javascript'});
                    const workerUrl = URL.createObjectURL(blob);

                    try {
                        const worker = new Worker(workerUrl);
                        this._workerUrl = workerUrl;
                        this._worker = worker;
                        this._setupMessageListeners();
                    } catch (error) {
                        URL.revokeObjectURL(workerUrl);
                        throw error;
                    }
                }

                /**
                 * 注册 Worker 的消息与错误处理器。
                 *
                 * @private
                 */
                _setupMessageListeners() {
                    if (!this._worker) {
                        return;
                    }

                    const worker = this._worker;

                    /**
                     * 处理 Worker 返回的任务结果。
                     *
                     * @param {MessageEvent} event - Worker 返回的消息事件；`event.data.id` 必须对应待处理任务，
                     *   `result` 是可结构化克隆的返回值，`error` 则是已序列化的名称、消息和堆栈。
                     */
                    worker.onmessage = (event) => {
                        // 重启后旧 Worker 仍可能排出迟到消息；实例校验防止它污染新 Worker 的任务队列。
                        if (this._worker !== worker) {
                            return;
                        }

                        const {id, result, error} = event.data;
                        // 任务 ID 将乱序返回的消息关联到对应 Promise；已取消或超时的迟到消息会被忽略。
                        if (!this._taskQueue.has(id)) {
                            return; // 任务可能已被取消或超时，直接忽略。
                        }

                        const {resolve, reject, timeoutId} = this._taskQueue.get(id);
                        if (timeoutId !== null) {
                            clearTimeout(timeoutId);
                        }

                        if (error) {
                            const workerError = new Error(error.message);
                            workerError.name = error.name || 'WorkerError';
                            workerError.stack = error.stack;
                            reject(workerError);
                        } else {
                            resolve(result);
                        }
                        this._taskQueue.delete(id);
                    };

                    /**
                     * 处理 Worker 的致命运行错误。
                     *
                     * @param {ErrorEvent} err - 无法归属到单个任务的 Worker 运行错误；其消息用于拒绝全部
                     *   待处理 Promise，随后实例进入已终止状态。
                     */
                    worker.onerror = (err) => {
                        if (this._worker !== worker) {
                            return;
                        }

                        const fatalError = new Error(`[SyncWorker] Worker encountered a fatal error: ${err.message} at ${err.filename}:${err.lineno}.`);
                        this._rejectAllTasks(fatalError);
                        this.terminate();
                    };

                    /**
                     * 处理 Worker 消息的反序列化错误。
                     */
                    worker.onmessageerror = () => {
                        if (this._worker !== worker) {
                            return;
                        }

                        const messageError = new Error('[SyncWorker] Failed to deserialize a message from the Worker.');
                        messageError.name = 'MessageError';
                        this._rejectAllTasks(messageError);
                        this.terminate();
                    };
                }

                /**
                 * 拒绝并清空所有待处理任务。
                 *
                 * @param {Error} error - 同一个拒绝原因会传给当前全部待处理 Promise；方法同时清除每个任务的
                 *   超时计时器和登记项，但不会自行终止 Worker。
                 * @private
                 */
                _rejectAllTasks(error) {
                    this._taskQueue.forEach(({reject, timeoutId}) => {
                        if (timeoutId !== null) {
                            clearTimeout(timeoutId);
                        }
                        reject(error);
                    });
                    this._taskQueue.clear();
                }

                /**
                 * 将函数和依赖项序列化为 Worker 脚本。
                 *
                 * @param {Array<[string, Function]>} funcs - 函数名与实现的条目；名称成为 Worker 消息协议中的
                 *   `functionName`，实现会被转换为源码，不能依赖未列入 `deps` 的词法闭包。
                 * @param {Array<{name: string, value: *}>} deps - 顶层依赖声明，按数组顺序生成源码；后项可引用
                 *   已生成的前项。名称重复、非法或值不可序列化时应在创建 Worker 前失败。
                 * @param {boolean} [injectCancelSignal=false] - 是否向可调用函数的参数末尾自动追加协作式取消信号
                 *   `cancellationSignal`；默认关闭，避免覆盖含默认参数函数的可选形参。
                 * @returns {string} 可执行的 Worker 脚本。
                 * @private
                 */
                _generateWorkerCode(funcs, deps, injectCancelSignal = false) {
                    /**
                     * 将支持的值序列化为 JavaScript 源码。
                     *
                     * @param {*} value - 要嵌入脚本的依赖值；支持原始值、BigInt、普通数组/对象、函数和类。
                     *   `undefined`、`NaN`、无穷值等需生成等价源码；平台对象和不可还原的原型实例不受支持。
                     * @param {WeakSet<object>} [seen] - 当前递归路径上的对象集合；内部调用传递同一集合以检测
                     *   真正的循环引用，调用入口可省略，方法不会把它暴露到生成脚本中。
                     * @returns {string} 序列化结果。
                     */
                    const serializeValue = (value, seen = new WeakSet()) => {
                        // 序列化目标是可执行 JavaScript 源码，而非 JSON；需保留函数、BigInt、NaN、Infinity 和 -0。
                        if (typeof value === 'function') {
                            return serializeFunction(value);
                        }

                        if (value === undefined) {
                            return 'undefined';
                        }

                        if (typeof value === 'number') {
                            if (Number.isNaN(value)) {
                                return 'NaN';
                            }
                            if (!Number.isFinite(value)) {
                                return value > 0 ? 'Infinity' : '-Infinity';
                            }
                            if (Object.is(value, -0)) {
                                return '-0';
                            }
                            return value.toString();
                        }

                        if (typeof value === 'bigint') {
                            return `${value.toString()}n`;
                        }

                        if (typeof value === 'string') {
                            return JSON.stringify(value);
                        }

                        if (typeof value === 'symbol') {
                            throw new TypeError('Symbol values are not supported.');
                        }

                        if (Array.isArray(value)) {
                            // WeakSet 仅跟踪当前递归路径，既能拒绝循环引用，也允许不同位置复用同一对象。
                            if (seen.has(value)) {
                                throw new TypeError('Circular references are not supported.');
                            }
                            seen.add(value);
                            try {
                                const elements = [];
                                for (let i = 0; i < value.length; i++) {
                                    elements.push(Object.prototype.hasOwnProperty.call(value, i)
                                                  ? serializeValue(value[i], seen)
                                                  : '');
                                }
                                const trailingComma = value.length > 0 && !Object.prototype.hasOwnProperty.call(value, value.length - 1)
                                                      ? ','
                                                      : '';
                                return `[${elements.join(',')}${trailingComma}]`;
                            } finally {
                                seen.delete(value);
                            }
                        }

                        if (typeof value === 'object' && value !== null) {
                            const prototype = Object.getPrototypeOf(value);
                            const isPlainObject = prototype === null || (
                                Object.prototype.toString.call(value) === '[object Object]' &&
                                typeof prototype?.constructor === 'function' &&
                                prototype.constructor.name === 'Object'
                            );
                            if (!isPlainObject) {
                                throw new TypeError(`Unsupported object type '${value.constructor?.name || 'Object'}'.`);
                            }
                            if (seen.has(value)) {
                                throw new TypeError('Circular references are not supported.');
                            }

                            seen.add(value);
                            try {
                                const props = [];
                                for (const key of Object.keys(value)) {
                                    const descriptor = Object.getOwnPropertyDescriptor(value, key);
                                    // 只读取数据描述符，避免序列化过程意外执行 getter 及其副作用。
                                    if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
                                        throw new TypeError(`Accessor property '${key}' is not supported.`);
                                    }
                                    // 计算属性名可避免 __proto__ 被解释为原型设置器。
                                    props.push(`[${JSON.stringify(key)}]: ${serializeValue(descriptor.value, seen)}`);
                                }
                                // 保留 Object.create(null) 的无原型特性。
                                return prototype === null
                                       ? `Object.assign(Object.create(null),{${props.join(',')}})`
                                       : `{${props.join(',')}}`;
                            } finally {
                                seen.delete(value);
                            }
                        }

                        return JSON.stringify(value);
                    };

                    /**
                     * 将函数转换为可嵌入 Worker 的表达式。
                     *
                     * @param {Function} func - 要转换为独立表达式源码的函数或类；其源码必须能在 Worker 的
                     *   严格模式下重新求值，原函数对象和闭包环境都不会被传输。
                     * @param {boolean} [allowClass=true] - 是否接受 `class` 声明；序列化普通可调用函数时可设为
                     *   `false`，从而避免把类误当作能直接调用的任务函数。
                     * @returns {string} 函数表达式源码。
                     */
                    const serializeFunction = (func, allowClass = true) => {
                        const source = Function.prototype.toString.call(func).trim();
                        // 合法用户 JS 函数的函数体不可能仅由 `{ [native code] }` 组成，避免误伤含该文本的注释或字符串。
                        if (/^[^{]*\{\s*\[native code]\s*}$/.test(source)) {
                            throw new TypeError('Native or bound functions are not supported.');
                        }
                        if (/^(?:get|set)\s/.test(source)) {
                            throw new TypeError('Getter and setter functions are not supported.');
                        }

                        // `\b` 放在 function 之后，避免 `function*()` 因 `*` 与 `(` 间无词边界而误判。
                        const isFunctionExpression = /^(?:async\s+)?function\b(?:\s*\*)?/.test(source);
                        const isArrowFunction = /^(?:async\s+)?(?:\([\s\S]*\)|[$_\p{ID_Start}][$\u200C\u200D_\p{ID_Continue}]*)\s*=>/u.test(source);
                        const isClass = /^class\b/.test(source);

                        if (isClass && !allowClass) {
                            throw new TypeError('Class constructors cannot be registered as callable functions.');
                        }
                        if (isFunctionExpression || isArrowFunction || isClass) {
                            return `(${source})`;
                        }

                        // 对象方法源码缺少 `function` 前缀，借助临时对象字面量把它还原为函数值。
                        return `(Object.values({${source}})[0])`;
                    };

                    const reservedDependencyNames = new Set([
                        'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
                        'debugger', 'default', 'delete', 'do', 'else', 'enum', 'export',
                        'extends', 'false', 'finally', 'for', 'function', 'if', 'implements',
                        'import', 'in', 'instanceof', 'interface', 'let', 'new', 'null',
                        'package', 'private', 'protected', 'public', 'return', 'static',
                        'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var',
                        'void', 'while', 'with', 'yield', 'eval', 'arguments',
                        'self', 'availableFunctions', 'runningTasks', 'normalizeError',
                        'Object', 'Map', 'Error', 'String'
                    ]);
                    const dependencyNames = new Set();

                    // 生成的脚本依次注入依赖、注册可调用函数，并安装基于消息的执行/取消协议。
                    let code = `
/* Dynamically Generated Worker Code. */
(() => {
    "use strict";
    
    /* -- Dependency Injection -- */
    /* Inject dependencies as constants into an isolated scope of the Worker. */
`;
                    for (const dep of deps) {
                        if (!dep || typeof dep !== 'object' || Array.isArray(dep)) {
                            throw new Error('[SyncWorker] Every dependency must be an object.');
                        }

                        const {name, value} = dep;

                        if (typeof name !== 'string' || !/^[$_\p{ID_Start}][$\u200C\u200D_\p{ID_Continue}]*$/u.test(name)) {
                            throw new Error(`[SyncWorker] Invalid dependency name '${String(name)}'.`);
                        }
                        if (reservedDependencyNames.has(name)) {
                            throw new Error(`[SyncWorker] Dependency name '${name}' is reserved.`);
                        }
                        if (dependencyNames.has(name)) {
                            throw new Error(`[SyncWorker] Duplicate dependency name '${name}'.`);
                        }
                        dependencyNames.add(name);

                        try {
                            code += `    const ${name} = ${serializeValue(value)};\n`;
                        } catch (e) {
                            throw new Error(`[SyncWorker] Dependency '${name}' could not be serialized: ${e.message}.`);
                        }
                    }

                    code += `
    /* -- Function registration -- */
    /* Store all callable functions in an object inside the Worker for searching by name. */
    const availableFunctions = Object.create(null);
`;
                    for (const [key, func] of funcs) {
                        try {
                            code += `    availableFunctions[${JSON.stringify(key)}] = ${serializeFunction(func, false)};\n`;
                        } catch (e) {
                            throw new Error(`[SyncWorker] Function '${key}' could not be serialized: ${e.message}.`);
                        }
                    }

                    const cancelSignalSetup = injectCancelSignal ? `
            /* Create a cancel signal object that will be passed as the last parameter to the user function. */
            /* This imitates the pattern of AbortController/AbortSignal, which is a standard asynchronous cancellation pattern. */
            const cancellationSignal = {
                isCancelled: () => cancellationState.cancelled,
                throwIfCancelled: () => {
                    if (cancellationState.cancelled) {
                        const error = new Error('[SyncWorker] Task was cancelled.');
                        error.name = 'CancellationError';
                        throw error;
                    }
                }
            };
` : '';

                    const invokeLine = injectCancelSignal
                                       ? `/* Execute the function and inject cancellationSignal. 'await' can handle both synchronous and asynchronous functions. */
                const result = await func(...args, cancellationSignal);`
                                       : `/* Execute the function. 'await' can handle both synchronous and asynchronous functions. */
                const result = await func(...args);`;

                    code += `
    /* -- Worker internal status -- */
    /* A Map used to track running tasks and their cancellation status. */
    const runningTasks = new Map();
    
    /**
     * Normalize any thrown JavaScript value into a serializable error object.
     * @param {*} error - Caught error or thrown value.
     * @returns {{name: string, message: string, stack: string}} Serializable error structure.
     */
    const normalizeError = (error) => {
        let name = 'Error';
        let message;
        let stack = '';
    
        try {
            if (typeof error?.name === 'string') {
                name = error.name;
            }
        } catch {
            /* Ignore property access errors and keep the default error name. */
        }
    
        try {
            if (typeof error?.message === 'string') {
                message = error.message;
            }
        } catch {
            /* Ignore property access errors and fall back to a safe string later. */
        }
    
        if (message === undefined) {
            try {
                message = String(error);
            } catch {
                message = 'Unknown error';
            }
        }
    
        try {
            if (typeof error?.stack === 'string') {
                stack = error.stack;
            }
        } catch {
            /* Ignore property access errors and keep an empty stack trace. */
        }
    
        return {name, message, stack};
    };
    
    /* -- Worker message processor -- */
    /**
     * Primary message processor for incoming execution requests and cancellation signals.
     * @param {MessageEvent} event - Message event from the main thread.
     */
    self.onmessage = async (event) => {
        const { type, id, functionName, args } = event.data;
    
        /* Processing messages of type 'cancel'. */
        if (type === 'cancel') {
            if (runningTasks.has(id)) {
                /* If the task is running, mark its cancellation status as true. */
                /* The executing function can respond to this change by checking cancellationSignal.isCancelled(). */
                runningTasks.get(id).cancelled = true;
            }
            return;
        }
    
        /* Only handle messages of type 'exec'. */
        if (type !== 'exec') {
            return;
        }
    
        const func = Object.prototype.hasOwnProperty.call(availableFunctions, functionName)
            ? availableFunctions[functionName]
            : null;
    
        if (typeof func === 'function') {
            /* Create and store the cancellation status for new tasks. */
            const cancellationState = { cancelled: false };
            runningTasks.set(id, cancellationState);
            ${cancelSignalSetup}
            try {
                ${invokeLine}
    
                /* Check if the task is marked as cancelled after completion. If so, no results will be sent to avoid race conditions. */
                if (cancellationState.cancelled) {
                    return;
                }
    
                self.postMessage({ id, result });
            } catch (e) {
                /* Only send errors when the task has not been canceled to avoid overwriting the CancellationError on the main thread. */
                if (!cancellationState.cancelled) {
                    /* Send a structured error object while retaining its key attributes. */
                    self.postMessage({ id, error: normalizeError(e) });
                }
            } finally {
                /* Regardless of success, failure, or cancellation, tasks must be cleared from the running queue to prevent memory leaks. */
                runningTasks.delete(id);
            }
        } else {
            /* If the function cannot be found, send a specific error. */
            self.postMessage({
                id,
                error: {
                    name: 'FunctionNotFoundError',
                    message: \`The function '\${functionName}' is not defined in the Worker.\`,
                    stack: (new Error()).stack
                }
            });
        }
    };
})();
`;

                    return code;
                }

                /**
                 * 按 ID 取消单个任务。
                 *
                 * @param {bigint} taskId - `_taskQueue` 中的精确任务键；未知或已经完成的 ID 会被忽略，
                 *   避免重复拒绝 Promise。
                 * @param {string} [errorName='CancellationError'] - 创建拒绝错误时写入 `Error.name` 的稳定名称；
                 *   超时调用使用 `TimeoutError`，主动取消使用默认名称，便于调用方分类处理。
                 * @param {string} [errorMessage='Task was cancelled.'] - 面向调用方的错误消息；只用于本地 Promise，
                 *   Worker 端收到的取消消息仍通过同一 `taskId` 关联正在运行的任务。
                 * @private
                 */
                _cancelTaskById(taskId, errorName = 'CancellationError', errorMessage = 'Task was cancelled.') {
                    if (this._taskQueue.has(taskId)) {
                        const task = this._taskQueue.get(taskId);
                        if (task.timeoutId !== null) {
                            clearTimeout(task.timeoutId);
                        }

                        const error = new Error(errorMessage);
                        error.name = errorName;
                        task.reject(error);

                        this._taskQueue.delete(taskId);
                        if (this._worker) {
                            // 取消是协作式的：主线程立即拒绝 Promise，Worker 只能在重新获得事件循环后读取取消消息。
                            try {
                                this._worker.postMessage({type: 'cancel', id: taskId});
                            } catch {
                                // 本地状态已清理，无需传播消息发送失败。
                            }
                        }
                    }
                }

                /**
                 * 使用原始配置重启 Worker。
                 *
                 * @returns {void}
                 */
                restart() {
                    this.terminate(); // 清理旧资源。
                    this._init();     // 使用保存的配置重新初始化。
                }

                /**
                 * 异步调用已注册的 Worker 函数。
                 *
                 * @template T
                 * @param {string} functionName - `config.callableFunctions` 中注册的精确键名；名称在发送前校验，
                 *   不允许借此访问 Worker 全局作用域中的其他函数。
                 * @param {object} [options={}] - 单次任务的消息、所有权转移和截止时间配置；不会改变后续任务。
                 * @param {Array} [options.args=[]] - 按原顺序传给目标函数的位置参数；每项必须可由结构化克隆
                 *   算法处理。取消信号由 Worker 在末尾自动追加，不应由调用方放入该数组。
                 * @param {Array<Transferable>} [options.transfer=[]] - 转移所有权的对象；发送后主线程中的对应资源会被分离。
                 * @param {number} [options.timeout=0] - 发送消息前设置的有限毫秒数；正数到期后以 `TimeoutError`
                 *   拒绝任务并通知 Worker 取消，`0` 或负数表示关闭计时。
                 * @param {boolean} [options.cancellable=true] - 是否参与全局软取消；设为 false 仍受超时和终止约束。
                 * @returns {Promise<T>} 以目标函数的可结构化克隆返回值兑现；`undefined`、数组、普通对象和
                 *   可克隆平台对象保持自身结构。Worker 抛出的错误会重建
                 *   `name`、`message`、`stack` 后拒绝，主动取消和超时分别使用可区分的错误名称。
                 * @throws {Error} Worker 不可用、函数名未注册或选项无效时同步抛出。
                 */
                exec(functionName, {args = [], transfer = [], timeout = 0, cancellable = true} = {}) {
                    if (!this._worker) {
                        throw new Error('[SyncWorker] Cannot execute task: the worker has been terminated.');
                    }
                    if (typeof functionName !== 'string' || functionName.length === 0) {
                        throw new Error('[SyncWorker] functionName must be a non-empty string.');
                    }

                    if (!this._callableNames.has(functionName)) {
                        const error = new Error(`The function '${functionName}' is not defined in the Worker.`);
                        error.name = 'FunctionNotFoundError';
                        throw error;
                    }
                    if (!Array.isArray(args)) {
                        throw new Error('[SyncWorker] options.args must be an array.');
                    }
                    if (!Array.isArray(transfer)) {
                        throw new Error('[SyncWorker] options.transfer must be an array.');
                    }
                    if (typeof timeout !== 'number' || !Number.isFinite(timeout)) {
                        throw new Error('[SyncWorker] options.timeout must be a finite number.');
                    }
                    if (typeof cancellable !== 'boolean') {
                        throw new Error('[SyncWorker] options.cancellable must be a boolean.');
                    }

                    const id = this._nextTaskId++;
                    return new Promise((resolve, reject) => {
                        let timeoutId = null;

                        if (timeout > 0) {
                            timeoutId = setTimeout(() => {
                                this._cancelTaskById(id, 'TimeoutError', `Task '${functionName}' timed out after ${timeout}ms.`);
                            }, timeout);
                        }

                        // 先登记队列再发送消息，避免 Worker 极快返回时查不到对应 Promise。
                        this._taskQueue.set(id, {resolve, reject, timeoutId, cancellable});
                        try {
                            this._worker.postMessage({type: 'exec', id, functionName, args}, transfer);
                        } catch (error) {
                            if (timeoutId !== null) {
                                clearTimeout(timeoutId);
                            }
                            this._taskQueue.delete(id);
                            reject(error);
                        }
                    });
                }

                /**
                 * 取消允许软取消的待处理任务，保留配置同步、探测任务和 Worker 实例。
                 */
                cancel() {
                    if (!this._worker || this._taskQueue.size === 0) {
                        return;
                    }

                    const cancellationError = new Error('[SyncWorker] All pending tasks were cancelled by a global cancel call.');
                    cancellationError.name = 'CancellationError';

                    this._taskQueue.forEach((task, id) => {
                        if (!task.cancellable) {
                            return;
                        }
                        if (task.timeoutId !== null) {
                            clearTimeout(task.timeoutId);
                        }
                        task.reject(cancellationError);
                        this._taskQueue.delete(id);
                        // 即使同步密集任务暂时无法响应，稍后返回的结果也会因登记已移除而被丢弃。
                        try {
                            this._worker.postMessage({type: 'cancel', id});
                        } catch {
                            // 本地状态已清理，无需传播消息发送失败。
                        }
                    });
                }

                /**
                 * 终止 Worker、拒绝待处理任务并释放 Blob URL。
                 */
                terminate() {
                    if (this._worker) {
                        this._worker.terminate();
                        this._worker = null;
                    }

                    if (this._taskQueue.size > 0) {
                        const terminationError = new Error('[SyncWorker] The worker has been terminated.');
                        terminationError.name = 'TerminationError';
                        this._rejectAllTasks(terminationError);
                    }

                    if (this._workerUrl) {
                        URL.revokeObjectURL(this._workerUrl);
                        this._workerUrl = null;
                    }
                }
            }

            /** 提供数学 Worker 的静态调用接口。 */
            class WorkerTools {
                /**
                 * 执行耗时数学计算的 Worker。
                 * 首次派发任务时惰性创建；尚未创建时调用 restart() 不会启动 Worker。
                 *
                 * @type {SyncWorker|null}
                 */
                static _mathWorker = null;
                /**
                 * Worker 任务的默认超时时间（毫秒）。
                 *
                 * @private
                 * @type {number}
                 */
                static _WORKER_TIMEOUT = 60000;
                /**
                 * 当前进行中的重启 Promise，用于合并并发重启请求。
                 *
                 * @private
                 * @type {Promise<void>|null}
                 */
                static _restartPromise = null;

                /**
                 * 当前 Worker 的环境同步 Promise；失败后由自动重启或后续调用重新建立。
                 *
                 * @private
                 * @type {Promise<void>|null}
                 */
                static _initPromise = null;
                /**
                 * 当前环境同步的标识，防止旧同步流程干扰重启后的 Worker。
                 *
                 * @private
                 * @type {symbol|null}
                 */
                static _stateId = null;

                /** 已完成环境同步的标识；取消任务时不得中断 initEnv。 */
                static _readyStateId = null;
                /** 取消批次标识，使等待初始化的过期任务不再派发。 */
                static _cancelId = Symbol();
                /**
                 * 当前软取消的探测及恢复 Promise，连续取消复用同一宽限期。
                 * @type {Promise<void>|null}
                 */
                static _cancelPromise = null;
                /** 软取消后等待 Worker 响应的最长时间（毫秒）。 */
                static _CANCEL_GRACE_TIME = 150;

                /**
                 * 阻止实例化静态工具类。
                 *
                 * @throws {Error} 始终抛出。
                 */
                constructor() {
                    throw new Error('[WorkerTools] WorkerTools is a static class and should not be instantiated.');
                }

                /**
                 * 判断 Worker 是否正在重启。
                 *
                 * @readonly
                 * @type {boolean}
                 */
                static get isRestarting() {
                    return this._restartPromise !== null;
                }

                /**
                 * 判断 Worker 是否存活且已完成当前环境同步。
                 *
                 * @readonly
                 * @type {boolean}
                 */
                static get isReady() {
                    return this._mathWorker !== null && !this._mathWorker.isTerminated &&
                        this._readyStateId === this._stateId;
                }

                /**
                 * 按需创建或重建数学 Worker，同时启动主线程配置同步。
                 *
                 * @private
                 * @returns {SyncWorker} 当前数学 Worker 实例；同步进度由 `_initPromise` 跟踪。
                 */
                static _ensureWorker() {
                    if (!this._mathWorker) {
                        this._mathWorker = new SyncWorker({
                            injectCancelSignal: true,
                            callableFunctions: {
                                setCalcAccuracy: (acc) => CalcConfig.globalCalcAccuracy = acc,
                                getCalcAccuracy: () => CalcConfig.globalCalcAccuracy,
                                setOutputAccuracy: (acc) => CalcConfig.outputAccuracy = acc,
                                getOutputAccuracy: () => CalcConfig.outputAccuracy,
                                setPrintMode: (mode) => CalcConfig.globalPrintMode = mode,
                                getPrintMode: () => CalcConfig.globalPrintMode,
                                initEnv: ({calcAcc, outputAcc, printMode}) => {
                                    CalcConfig.globalCalcAccuracy = calcAcc;
                                    CalcConfig.outputAccuracy = outputAcc;
                                    CalcConfig.globalPrintMode = printMode;
                                },
                                powerFunctionAnalysis: (list, functions) => PowerFunctionTools.powerFunctionAnalysis(list, functions),
                                statisticsCalc: (listA, listB, functions) => StatisticsTools.statisticsCalc(listA, listB, functions),
                                radicalFunctionAnalysis: (z, n, functions) => RadicalFunctionTools.radicalFunctionAnalysis(z, n, functions),
                                valueList: (f, g, start, step, end, cancellationSignal) =>
                                    FuncValueListTools.valueListCancellable(f, g, start, step, end, cancellationSignal),
                                // 收到任务时即确定默认值，避免让出事件循环后读到后续配置。
                                exec: async (expr, {
                                    calcAcc = CalcConfig.globalCalcAccuracy,
                                    outputAcc = CalcConfig.outputAccuracy,
                                    calcMode,
                                    outputMode,
                                    printMode = CalcConfig.globalPrintMode,
                                    f,
                                    g
                                } = {}, cancellationSignal) => {
                                    // 先让出事件循环，使已排队的取消消息能在同步计算前生效。
                                    await new Promise(resolve => setTimeout(resolve, 0));
                                    cancellationSignal.throwIfCancelled();
                                    const result = CalcTools.exec(expr, {
                                        calcAcc: calcAcc,
                                        outputAcc: outputAcc,
                                        calcMode: calcMode,
                                        outputMode: outputMode,
                                        printMode: printMode,
                                        f: f,
                                        g: g
                                    });
                                    cancellationSignal.throwIfCancelled();
                                    return result;
                                }
                            },
                            dependencies: [
                                {name: 'TokenConfig', value: TokenConfig},
                                {name: 'Public', value: Public},
                                {name: 'CalcConfig', value: CalcConfig},
                                {name: 'BigNumber', value: BigNumber},
                                {name: 'ComplexNumber', value: ComplexNumber},
                                {name: 'MathPlus', value: MathPlus},
                                {name: 'PowerFunctionTools', value: PowerFunctionTools},
                                {name: 'StatisticsTools', value: StatisticsTools},
                                {name: 'RadicalFunctionTools', value: RadicalFunctionTools},
                                {name: 'FuncValueListTools', value: FuncValueListTools},
                                {name: 'CalcTools', value: CalcTools}
                            ]
                        });
                        // 初始化独立于重启锁，首次同步期间仍允许强制重启。
                        this._initPromise = this._restoreState();
                    } else if (this._mathWorker.isTerminated && !this._restartPromise) {
                        // 同步失败会终止实例；下一次调用必须替换已拒绝的初始化 Promise。
                        this._mathWorker.restart();
                        this._initPromise = this._restoreState();
                    }
                    return this._mathWorker;
                }

                /**
                 * 分发 Worker 任务，并在意外失败后恢复 Worker 状态。
                 *
                 * @private
                 * @template T
                 * @param {string} funcName - 数学 Worker 已注册的公开函数名；故障重启后不会自动重试本次调用。
                 * @param {Array} [args=[]] - 可结构化克隆的位置参数；本方法会整体传给 `SyncWorker.exec`，不会改动
                 *   数组内容。发送后统一使用 `_WORKER_TIMEOUT` 计时，不包含等待初始化、取消探测或重启的时间。
                 * @param {object} [options={}] - 任务调度选项。
                 * @param {boolean} [options.cancellable=true] - 配置同步设为 false，避免被业务软取消丢弃。
                 * @returns {Promise<T>} 目标 Worker 方法的原始结果；Worker 意外终止或任务超时会触发重启，
                 *   恢复后仍以本次错误拒绝；业务计算错误和主动终止、取消直接以原错误拒绝。
                 *   等待中的重启失败时，以该错误拒绝本次任务。
                 */
                static async _dispatch(funcName, args = [], {cancellable = true} = {}) {
                    const cancelId = this._cancelId;
                    try {
                        this._ensureWorker();

                        // 等待取消探测及环境同步，避免向即将重启的 Worker 派发新任务。
                        let initPromise;
                        do {
                            if (this._cancelPromise) {
                                // 探测错误由取消调用方处理，派发仍以当前重启和同步状态为准。
                                await this._cancelPromise.catch(() => {
                                });
                            }
                            if (this._restartPromise) {
                                try {
                                    await this._restartPromise;
                                } catch (error) {
                                    // 直接拒绝本次调用，避免等待同一次重启的请求再次发起恢复。
                                    return Promise.reject(error);
                                }
                            }
                            initPromise = this._initPromise;
                            await initPromise.catch(error => {
                                // 旧同步的失败由新一轮同步接替；当前同步失败交给外层恢复逻辑。
                                if (!this._restartPromise && initPromise === this._initPromise) {
                                    throw error;
                                }
                            });
                        } while (this._cancelPromise || this._restartPromise || initPromise !== this._initPromise);

                        if (cancellable && cancelId !== this._cancelId) {
                            const error = new Error('[WorkerTools] Task was cancelled before dispatch.');
                            error.name = 'CancellationError';
                            // 取消直接拒绝本次调用，无需进入故障恢复逻辑。
                            return Promise.reject(error);
                        }

                        return await this._mathWorker.exec(funcName, {
                            args,
                            timeout: this._WORKER_TIMEOUT,
                            cancellable
                        });
                    } catch (e) {
                        // 主动终止或取消不触发自动恢复。
                        if (e?.name === 'TerminationError' || e?.name === 'CancellationError') {
                            throw e;
                        }

                        // 仅在 Worker 真正崩溃/已终止或同步阻塞超时时重启；普通业务/语法错误直接抛出。
                        const needRestart = !this._mathWorker || this._mathWorker.isTerminated || e?.name === 'TimeoutError';
                        if (!needRestart) {
                            throw e;
                        }

                        try {
                            await this.restart();
                        } catch (restartErr) {
                            console.error('[WorkerTools] Auto-restart failed:', restartErr);
                        }

                        // 恢复 Worker 后仍向调用方报告本次失败。
                        throw e;
                    }
                }

                /**
                 * 首次启动或重启后同步主线程配置；配置在等待期间变化时补发最新快照。
                 *
                 * @private
                 * @returns {Promise<void>} 当前同步轮次就绪后兑现；同步失败或被新一轮重启取代时拒绝。
                 */
                static async _restoreState() {
                    const worker = this._mathWorker;
                    const stateId = this._stateId = Symbol();
                    this._readyStateId = null;
                    // 若 initEnv 等待期间主线程配置再次变更，补同步一次最新快照，消除重启窗口期配置丢失。
                    while (true) {
                        const snapshot = {
                            calcAcc: CalcConfig.globalCalcAccuracy,
                            outputAcc: CalcConfig.outputAccuracy,
                            printMode: CalcConfig.globalPrintMode
                        };

                        try {
                            // 为 initEnv 加上超时保护，避免环境同步永久挂起。
                            await worker.exec('initEnv', {
                                args: [snapshot],
                                timeout: 10000,
                                cancellable: false
                            });
                        } catch (error) {
                            // 旧初始化被重启中断时，不得终止已接替它的新 Worker。
                            if (worker === this._mathWorker && stateId === this._stateId) {
                                worker.terminate();
                            }
                            throw error;
                        }

                        if (stateId !== this._stateId) {
                            const error = new Error('[WorkerTools] State sync was superseded by a restart.');
                            error.name = 'TerminationError';
                            throw error;
                        }

                        if (
                            snapshot.calcAcc === CalcConfig.globalCalcAccuracy &&
                            snapshot.outputAcc === CalcConfig.outputAccuracy &&
                            snapshot.printMode === CalcConfig.globalPrintMode
                        ) {
                            break;
                        }
                    }
                    this._readyStateId = stateId;
                }

                /**
                 * 重启已创建的 Worker 并恢复主线程配置；并发重启请求等待同一轮恢复。
                 *
                 * @returns {Promise<void>} 恢复完成后兑现；尚未创建 Worker 时直接兑现。
                 */
                static async restart() {
                    if (!this._mathWorker) {
                        return;
                    }

                    if (!this._restartPromise) {
                        // 异步执行 Worker 重启并恢复环境状态，单例 Promise 锁防止重复重启。
                        this._restartPromise = Promise.resolve().then(() => {
                            this._mathWorker.restart();
                            this._initPromise = this._restoreState();
                            return this._initPromise;
                        }).finally(() => {
                            this._restartPromise = null;
                        });
                    }

                    await this._restartPromise;
                }

                /**
                 * 软取消所有正在执行或等待派发的业务任务，保留环境初始化。
                 * 若 Worker 在宽限期内仍无法响应轻量查询，再重启以中断同步长计算。
                 *
                 * @returns {Promise<void>} 就绪的 Worker 恢复响应或当前重启完成后解析；首次同步期间仅作废旧任务。
                 */
                static async cancelWorker() {
                    this._cancelId = Symbol();
                    if (this._restartPromise) {
                        return this._restartPromise;
                    }
                    if (!this._mathWorker || this._mathWorker.isTerminated) {
                        return;
                    }

                    if (this._readyStateId !== this._stateId) {
                        return;
                    }

                    const worker = this._mathWorker;
                    const stateId = this._stateId;
                    // 每次都取消新加入的业务任务；配置同步和已有探测不参与全局软取消。
                    worker.cancel();
                    if (!this._cancelPromise) {
                        this._cancelPromise = (async () => {
                            try {
                                // 使用底层查询，固定首次取消的截止时间，避免连续输入推迟重启。
                                await worker.exec('getCalcAccuracy', {
                                    timeout: this._CANCEL_GRACE_TIME,
                                    cancellable: false
                                });
                            } catch (error) {
                                if (worker !== this._mathWorker || stateId !== this._stateId ||
                                    error.name === 'CancellationError' || error.name === 'TerminationError') {
                                    return;
                                }
                                if (error.name === 'TimeoutError' || worker.isTerminated) {
                                    await this.restart();
                                } else {
                                    throw error;
                                }
                            }
                        })().finally(() => {
                            this._cancelPromise = null;
                        });
                    }
                    return this._cancelPromise;
                }

                /**
                 * 一次同步 Worker 的计算精度、输出精度和输出模式。
                 * @param {{calcAcc: number, outputAcc: number, printMode: string}} config - 已校验的环境快照。
                 * @returns {Promise<void>} 环境同步完成后兑现。
                 */
                static initEnv(config) {
                    return this._dispatch('initEnv', [config], {cancellable: false});
                }

                /**
                 * 设置当前 Worker 的默认计算精度；重启时会重新同步主线程的默认精度。
                 *
                 * @param {number} [acc] - `1` 到 Worker 支持上限之间的正整数有效位数；省略时采用计算精度上限。
                 * @returns {Promise<number|undefined>} 设置成功后兑现为传入的 `acc`；实际生效值由 `getCalcAccuracy()` 读取。
                 */
                static setCalcAccuracy(acc) {
                    return this._dispatch('setCalcAccuracy', [acc], {cancellable: false});
                }

                /**
                 * 获取 Worker 的默认计算精度。
                 *
                 * @returns {Promise<number>} Worker 当前上下文中的正整数有效位数，不读取主线程缓存。
                 */
                static getCalcAccuracy() {
                    return this._dispatch('getCalcAccuracy');
                }

                /**
                 * 设置当前 Worker 的默认输出精度。
                 *
                 * @param {number} [acc] - 输出精度策略；正整数表示绝对位数，`(0, 1)` 内的值表示比例，
                 *   非正值表示保留计算精度。省略时采用 Worker 当前的计算精度。
                 * @returns {Promise<number|undefined>} 设置成功后兑现为传入的 `acc`；实际生效值由 `getOutputAccuracy()` 读取。
                 */
                static setOutputAccuracy(acc) {
                    return this._dispatch('setOutputAccuracy', [acc], {cancellable: false});
                }

                /**
                 * 获取 Worker 的默认输出精度。
                 *
                 * @returns {Promise<number>} Worker 当前输出精度策略的原始数值，可能是绝对位数、比例或非正值。
                 */
                static getOutputAccuracy() {
                    return this._dispatch('getOutputAccuracy');
                }

                /**
                 * 设置 Worker 的复数输出模式。
                 *
                 * @param {'algebra'|'polar'} [mode] - 后续格式化任务采用的复数形式；`algebra` 输出实部/虚部，
                 *   `polar` 输出模/辐角。省略时保持当前模式，无效值由 Worker 端拒绝。
                 * @returns {Promise<'algebra'|'polar'|undefined>} 设置成功后兑现为传入的 `mode`。
                 */
                static setPrintMode(mode) {
                    return this._dispatch('setPrintMode', [mode], {cancellable: false});
                }

                /**
                 * 获取 Worker 的复数输出模式。
                 *
                 * @returns {Promise<'algebra'|'polar'>} Worker 当前复数输出模式，不读取主线程缓存。
                 */
                static getPrintMode() {
                    return this._dispatch('getPrintMode');
                }

                /**
                 * 分析四次及以下多项式的区间、极值、拐点和根。
                 *
                 * @param {Array<string|number|bigint|BigNumber|ComplexNumber|Array>} list - 长度固定为 5、按降幂排列的
                 *   实系数（对应 ax⁴ + bx³ + cx² + dx + e，低次项须以 0 填充）；参数通过结构化克隆传入 Worker，调用期间不会修改主线程数组。
                 * @param {{f?:string,g?:string}} [functions] - 本次系数表达式可调用的自定义函数。
                 * @returns {Promise<PowerFunctionAnalysisResult>} 与同步分析器完全同构的结果；区间、点和根均已
                 *   格式化为字符串，哨兵值的含义见 `PowerFunctionAnalysisResult`。
                 */
                static powerFunctionAnalysis(list, functions) {
                    return this._dispatch('powerFunctionAnalysis', [list, functions]);
                }

                /**
                 * 计算两组数据的统计指标与回归模型。
                 *
                 * @param {Array<ComplexNumber|string|number>} listA - 非空实数自变量样本；必须和 `listB` 等长，
                 *   相同索引组成一个观测点。
                 * @param {Array<ComplexNumber|string|number>} listB - 非空实数因变量样本；样本数量决定可拟合的
                 *   回归阶数，传输后主线程中的数组仍保持可用。
                 * @param {{f?:string,g?:string,includeExportEquation?:boolean}} [options] - 样本可调用的函数及是否附带导出方程。
                 * @returns {Promise<StatisticsAnalysisResult>} 与同步统计器完全同构的固定字段对象；所有七种
                 *   回归模型即使不可计算也保留各自的 `RegressionModelResult` 占位结构。
                 */
                static statisticsCalc(listA, listB, options) {
                    return this._dispatch('statisticsCalc', [listA, listB, options]);
                }

                /**
                 * 计算复数的 n 次方根。
                 *
                 * @param {ComplexNumber|string|number|bigint|BigNumber|Array} z - 任意可解析的实数或复数被开方数。
                 * @param {ComplexNumber|string|number|bigint|BigNumber|Array} n - 经精度修正后必须为纯实正整数；
                 *   过大的 `n` 仍计算通式，但数值解只返回配置允许的前若干项。
                 * @param {{f?:string,g?:string}} [functions] - 被开方数和根指数可调用的自定义函数。
                 * @returns {Promise<{z:string,n:string,formula:string,kRange:[string,string],numericalResults:Array<string>,overflow:boolean}>}
                 *   规范化输入、含 `[k]` 的根通式、完整序号范围、受展示上限约束的数值根以及截断标记。
                 */
                static radicalFunctionAnalysis(z, n, functions) {
                    return this._dispatch('radicalFunctionAnalysis', [z, n, functions]);
                }

                /**
                 * 按范围和步长生成 f(x)、g(x) 的函数值列表。
                 *
                 * @param {string} f - 内部词元格式的 `f(x)` 表达式；可以引用 `g(x)`，逐点错误单独返回。
                 * @param {string} g - 内部词元格式的 `g(x)` 表达式；可以引用 `f(x)`，与 `f` 共享自变量区间。
                 * @param {string|number|bigint} start - 纯实闭区间起点，必须不大于 `end`；高精度小数用内部表达式字符串传入。
                 * @param {string|number|bigint} step - 严格为正的纯实增量；不会为命中终点而调整。
                 * @param {string|number|bigint} end - 纯实闭区间终点；结果数超过上限时截断并标记省略。
                 * @returns {Promise<{varList:Array<string>,f:Array<string>,g:Array<string>}>} 三个索引对齐的数组；
                 *   单点错误和超出展示上限时使用的尾部哨兵与同步 `FuncValueListTools.valueList` 一致。
                 *   分批采样期间可响应取消。
                 */
                static valueList(f, g, start, step, end) {
                    return this._dispatch('valueList', [f, g, start, step, end]);
                }

                /**
                 * 在 Worker 中计算数学表达式。
                 *
                 * @param {string} expr - 内部数学词元表达式；在 Worker 中解析，返回值包含其规范化形式。
                 * @param {object} [options={}] - 仅覆盖本任务的计算上下文；省略字段时使用 Worker 收到任务时的默认配置。
                 * @param {number} [options.calcAcc] - 本任务及其嵌套函数调用使用的正整数有效位数；不持久化。
                 * @param {number} [options.outputAcc] - 本任务的最终显示精度，可用绝对位数、比例或非正跟随值。
                 * @param {'calc'|'syntaxCheck'} [options.calcMode='calc'] - 计算或语法检查模式。
                 * @param {'output'|'mid'} [options.outputMode='output'] - `output` 返回显示字符串，`mid` 保留可继续
                 *   计算的内部表示；后者的结果类型不能按普通字符串消费。
                 * @param {'algebra'|'polar'} [options.printMode] - 本任务的复数输出形式，不修改默认配置。
                 * @param {string} [options.f] - 本任务中 `f` 对应的函数体，可引用 `[x]`、`g`。
                 * @param {string} [options.g] - 本任务中 `g` 对应的函数体，可引用 `[x]`、`f`。
                 * @returns {Promise<{result:string|[[number,bigint,number],[number,bigint,number]],expr:string,noiseMag?:[number,number]}>}
                 *   `result` 为显示字符串或复数内部二元组；`mid` 额外返回两分量的 `noiseMag`；
                 *   `expr` 始终为规范化表达式。
                 */
                static exec(expr, {calcAcc, outputAcc, calcMode, outputMode, printMode, f, g} = {}) {
                    return this._dispatch('exec', [expr, {calcAcc, outputAcc, calcMode, outputMode, printMode, f, g}]);
                }
            }

            window.SyncWorker = SyncWorker;
            window.WorkerTools = WorkerTools;
        })();