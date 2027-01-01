(() => {
    "use strict";

    const {ready, requestJson, setStatus} = window.WhalgebraUI;

    function disableLinks(selector) {
        document.querySelectorAll(selector).forEach((link) => {
            link.removeAttribute("href");
            link.setAttribute("aria-disabled", "true");
            link.setAttribute("tabindex", "-1");
        });
    }

    async function updateServiceStatus() {
        const status = document.querySelector("[data-service-status]");
        if (window.location.protocol === "file:") {
            document.body.classList.add("environment-file");
            disableLinks("[data-server-only]");
            setStatus(status, "warning", "Local file preview");
            return true;
        }
        setStatus(status, "loading", "Checking local service…");
        try {
            await requestJson("/api/tools/status");
            setStatus(status, "ready", "Local tools connected");
            return true;
        } catch (error) {
            if (error.code === "TOOLS_DISABLED_IN_LAN") {
                disableLinks("[data-server-only=tool]");
                setStatus(status, "warning", "LAN preview · Build tools disabled");
                return true;
            }
            setStatus(status, "warning", "Tool API unavailable");
            return false;
        }
    }

    async function loadReleases() {
        if (window.location.protocol === "file:") {
            return {development: true};
        }
        try {
            return await requestJson("/api/releases");
        } catch {
            // 无法确认安装包时保留网页版，下载入口维持禁用状态。
            return {};
        }
    }

    function updateReleases(releases) {
        const versions = {standalone: releases.standalone, web: releases.web};
        for (const link of document.querySelectorAll("[data-download]")) {
            const platform = link.dataset.download;
            const installer = releases.installers?.[platform];
            const name = installer?.name;
            const suffix = platform === "windows" ? "-win-x64.exe" : ".apk";
            const match = typeof name === "string" && /^whalgebra(?:-(v\d+\.\d+\.\d+))?(-win-x64\.exe|\.apk)$/u.exec(name);
            if (!match || match[2] !== suffix) {
                continue;
            }
            link.href = "./dist/" + encodeURIComponent(name);
            link.download = name;
            link.removeAttribute("aria-disabled");
            // 下载地址由文件名决定，元数据与文件名不一致时不显示可能有误的版本。
            versions[platform] = installer.version === match[1] ? installer.version : null;
        }
        for (const label of document.querySelectorAll("[data-version]")) {
            const key = label.dataset.version;
            if (Object.hasOwn(versions, key)) {
                const version = versions[key];
                label.textContent = typeof version === "string" && /^v\d+\.\d+\.\d+$/u.test(version) ? version + " · " : "";
            }
        }
    }

    ready(async () => {
        const releases = await loadReleases();
        updateReleases(releases);
        // 服务明确开放开发入口时才启用切换，地址片段不能打开仅发布站点的工具。
        if (releases.development !== true) {
            return;
        }
        document.querySelector(".portal-modes").hidden = false;
        const modes = document.querySelectorAll(".portal-modes a");
        const panels = document.querySelectorAll("[data-panel]");
        const brand = document.querySelector(".portal-brand");
        let serviceChecked = false;

        function showMode() {
            const release = window.location.hash === "#release";
            const mode = release ? "release" : "development";
            for (const link of modes) {
                link.setAttribute("aria-current", link.hash === "#" + mode ? "page" : "false");
            }
            for (const panel of panels) {
                panel.hidden = panel.dataset.panel !== mode;
            }
            document.title = release ? "Release | Whalgebra" : "Development | Whalgebra";
            brand.href = document.querySelector(`[data-panel="${mode}"] .portal-action--primary`).href;

            // 只在进入开发模式时探测。连接失败后允许再次进入时重查，避免并发探测。
            if (!release && !serviceChecked) {
                serviceChecked = true;
                updateServiceStatus().then((checked) => serviceChecked = checked);
            }
        }

        window.addEventListener("hashchange", showMode);
        showMode();
    });
})();
