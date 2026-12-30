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
            return;
        }
        try {
            await requestJson("/api/tools/status");
            setStatus(status, "ready", "Local tools connected");
        } catch (error) {
            if (error.code === "TOOLS_DISABLED_IN_LAN") {
                disableLinks("[data-server-only=tool]");
                setStatus(status, "warning", "LAN preview · Build tools disabled");
                return;
            }
            setStatus(status, "warning", "Tool API unavailable");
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
        for (const link of document.querySelectorAll("[data-download]")) {
            const installer = releases.installers?.[link.dataset.download];
            if (installer?.name) {
                link.href = "./dist/" + encodeURIComponent(installer.name);
                link.download = installer.name;
                link.removeAttribute("aria-disabled");
            }
        }
        for (const label of document.querySelectorAll("[data-version]")) {
            const key = label.dataset.version;
            const installer = releases.installers?.[key];
            const version = installer ? installer.version : releases[key];
            if (installer?.name || typeof version === "string") {
                label.textContent = version ? version + " · " : "";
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

            // 仅首次进入开发模式时探测服务，发布入口不依赖工具 API。
            if (!release && !serviceChecked) {
                serviceChecked = true;
                updateServiceStatus();
            }
        }

        window.addEventListener("hashchange", showMode);
        showMode();
    });
})();
