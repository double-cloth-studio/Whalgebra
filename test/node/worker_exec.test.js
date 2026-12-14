import {resolveObjectURL} from "node:buffer";
import {readFile} from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import {verifyWorkerExecDefaults} from "../browser/lifecycle_regression.js";
import {createCalcCoreWindow} from "./helpers/calc_core.js";

// 执行发行版生成的 Worker 脚本。用微任务按发送顺序投递消息，
// 保证紧随 exec 的配置更新在其让出的计时器恢复前生效。
class TestWorker {
    constructor(url) {
        this.ready = resolveObjectURL(url).text().then(source => {
            const self = {postMessage: data => this.onmessage({data: structuredClone(data)})};
            vm.runInNewContext(source, {self, console, structuredClone, setTimeout, clearTimeout});
            return self;
        });
    }

    postMessage(message) {
        const data = structuredClone(message);
        this.ready.then(self => self.onmessage({data})).catch(error => this.onerror(error));
    }

    terminate() {
    }
}

test("Worker exec keeps received defaults and preserves per-call overrides", async t => {
    const {WorkerTools} = await createCalcCoreWindow({Worker: TestWorker});
    t.after(() => WorkerTools._mathWorker?.terminate());
    const cases = JSON.parse(await readFile(new URL("../cases/test_worker_exec.json", import.meta.url), "utf8"));
    await verifyWorkerExecDefaults(WorkerTools, cases);
});
