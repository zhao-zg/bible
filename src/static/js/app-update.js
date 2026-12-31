/**
 * APK 内部更新功能
 * 支持应用内下载和安装APK
 */
(function() {
    'use strict';

    // ==================== 公共工具函数 ====================
    
    // 获取 CapacitorHttp（兼容多种访问方式）
    function getCapacitorHttp() {
        if (!window.Capacitor) return null;
        if (window.Capacitor.CapacitorHttp) return window.Capacitor.CapacitorHttp;
        if (window.Capacitor.Plugins) {
            if (window.Capacitor.Plugins.CapacitorHttp) return window.Capacitor.Plugins.CapacitorHttp;
            if (window.Capacitor.Plugins.Http) return window.Capacitor.Plugins.Http;
        }
        return null;
    }
    
    // 下载文件（返回 Blob）
    async function downloadFile(url, onProgress, options) {
        options = options || {};
        var CapacitorHttp = getCapacitorHttp();
        var startTime = Date.now();
        var blob;

        // 优先使用 fetch + ReadableStream 实现实时进度和速率
        var useStreamingFetch = typeof fetch === 'function';

        if (useStreamingFetch) {
            var request = { method: 'GET', cache: 'no-cache' };
            if (options.controller) request.signal = options.controller.signal;
            var response = await fetch(url, request);
            if (!response.ok) throw new Error('HTTP ' + response.status);

            var contentLength = parseInt(response.headers.get('Content-Length') || '0', 10);
            var reader = response.body ? response.body.getReader() : null;

            if (reader) {
                // 流式读取：实时计算进度和速率
                var chunks = [];
                var receivedLength = 0;
                var lastReportTime = 0;
                var lastReportedBytes = 0;
                var currentSpeed = 0;

                while (true) {
                    var result = await reader.read();
                    if (result.done) break;

                    chunks.push(result.value);
                    receivedLength += result.value.length;

                    var now = Date.now();
                    // 每 500ms 报告一次进度
                    if (onProgress && (now - lastReportTime >= 500 || receivedLength === result.value.length)) {
                        var elapsed = (now - startTime) / 1000;
                        currentSpeed = elapsed > 0 ? Math.round(receivedLength / 1024 / elapsed) : 0;
                        var pct = contentLength > 0 ? Math.min(Math.round(receivedLength / contentLength * 70) + 10, 79) : 10;
                        var downloadedMB = (receivedLength / 1024 / 1024).toFixed(2);
                        var msg = contentLength > 0
                            ? '正在下载... ' + downloadedMB + ' / ' + (contentLength / 1024 / 1024).toFixed(2) + ' MB'
                            : '正在下载... ' + downloadedMB + ' MB';
                        onProgress(msg, pct, currentSpeed, receivedLength);
                        lastReportTime = now;
                        lastReportedBytes = receivedLength;
                    }
                }

                // 确保最后一次字节也被报告
                if (onProgress && receivedLength > lastReportedBytes) {
                    var finalElapsed = (Date.now() - startTime) / 1000;
                    currentSpeed = finalElapsed > 0 ? Math.round(receivedLength / 1024 / finalElapsed) : 0;
                    onProgress('正在下载... ' + (receivedLength / 1024 / 1024).toFixed(2) + ' MB', 79, currentSpeed, receivedLength);
                }

                blob = new Blob(chunks, { type: 'application/vnd.android.package-archive' });
            } else {
                // body 不可读，降级为整体读取
                blob = await response.blob();
            }
        } else if (CapacitorHttp) {
            // 无 fetch 环境，降级使用 CapacitorHttp（无实时进度）
            var httpResponse = await CapacitorHttp.get({
                url: url,
                responseType: 'blob',
                connectTimeout: options.connectTimeout || 60000,
                readTimeout: options.readTimeout || 300000,
                headers: options.headers || {}
            });

            if (httpResponse.status !== 200 && httpResponse.status !== 206) {
                throw new Error('HTTP ' + httpResponse.status);
            }

            if (httpResponse.data instanceof Blob) {
                blob = httpResponse.data;
            } else if (typeof httpResponse.data === 'string') {
                var binaryString = atob(httpResponse.data);
                var bytes = new Uint8Array(binaryString.length);
                for (var i = 0; i < binaryString.length; i++) {
                    bytes[i] = binaryString.charCodeAt(i);
                }
                blob = new Blob([bytes], { type: 'application/vnd.android.package-archive' });
            } else {
                throw new Error('未知的响应数据类型');
            }
        } else {
            throw new Error('无可用下载方式');
        }

        // 计算平均速率
        var elapsed = (Date.now() - startTime) / 1000;
        var avgSpeed = elapsed > 0 ? Math.round(blob.size / 1024 / elapsed) : 0;
        if (onProgress) {
            onProgress('下载完成: ' + (blob.size / 1024 / 1024).toFixed(2) + ' MB (平均 ' + formatSpeed(avgSpeed) + ')', 80, avgSpeed, blob.size);
        }

        return blob;
    }
    
    // Blob 转 base64
    async function blobToBase64(blob, onProgress) {
        var arrayBuffer = await blob.arrayBuffer();
        var bytes = new Uint8Array(arrayBuffer);
        var binary = '';
        var chunkSize = 8192;
        
        for (var i = 0; i < bytes.length; i += chunkSize) {
            var chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
            binary += String.fromCharCode.apply(null, chunk);
            if (onProgress && i % (chunkSize * 10) === 0) {
                onProgress(Math.round((i / bytes.length) * 100));
            }
        }
        return btoa(binary);
    }
    
    // 保存文件到 Capacitor Filesystem
    async function saveToFilesystem(filepath, base64Data, directory, checkCancelled) {
        var Filesystem = window.Capacitor.Plugins.Filesystem;
        if (!Filesystem) throw new Error('Filesystem 插件未加载');
        
        var dirPath = filepath.substring(0, filepath.lastIndexOf('/'));
        if (dirPath) {
            try {
                await Filesystem.mkdir({ path: dirPath, directory: directory, recursive: true });
            } catch (e) { }
        }
        
        if (checkCancelled) checkCancelled();
        await Filesystem.writeFile({ path: filepath, data: base64Data, directory: directory, recursive: true });
        if (checkCancelled) checkCancelled();
        var getUriResult = await Filesystem.getUri({ path: filepath, directory: directory });
        return getUriResult.uri;
    }

    // ==================== AppUpdate 对象 ====================

    const AppUpdate = {
        config: {
            versionUrl: null,
            currentVersion: null,
            get speedtestSize() { return (window.CX_SERVERS && window.CX_SERVERS.speedtest && window.CX_SERVERS.speedtest.size) || 300 * 1024; },
            get speedtestTimeoutPer100kb() { return (window.CX_SERVERS && window.CX_SERVERS.speedtest && window.CX_SERVERS.speedtest.timeoutPer100kb) || 2; },
            get speedtestFastThreshold() { var v = window.CX_SERVERS && window.CX_SERVERS.speedtest && window.CX_SERVERS.speedtest.fastThreshold; return (v !== undefined && v !== null) ? v : 500; },
            get mirrors() {
                return (window.CX_SERVERS && window.CX_SERVERS.githubMirrors) || [];
            }
        },
        isCapacitor: false,

        init: function() {
            this.isCapacitor = window.Capacitor && window.Capacitor.isNativePlatform();
            if (!this.isCapacitor) return;
            console.log('[更新] 初始化更新模块');
            this.cleanupOldApks();
            this.loadConfig();
            // 自动检查更新统一由 CXHotUpdate 调度
        },

        // 清理上次更新遗留的 APK 文件（安装完成后重启时执行）
        cleanupOldApks: async function() {
            var Filesystem = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
            if (!Filesystem) return;
            var dirs = [
                { dir: 'EXTERNAL', path: 'Download' },
                { dir: 'CACHE',    path: 'downloads' },
                { dir: 'DATA',     path: 'downloads' }
            ];
            for (var i = 0; i < dirs.length; i++) {
                try {
                    var result = await Filesystem.readdir({ path: dirs[i].path, directory: dirs[i].dir });
                    var files = result && result.files;
                    if (!files) continue;
                    for (var j = 0; j < files.length; j++) {
                        var entry = files[j];
                        var name = typeof entry === 'string' ? entry : (entry && entry.name);
                        if (name && name.endsWith('.apk')) {
                            try {
                                await Filesystem.deleteFile({ path: dirs[i].path + '/' + name, directory: dirs[i].dir });
                                console.log('[更新] 已清理旧 APK:', name);
                            } catch (e) { /* 删除失败忽略 */ }
                        }
                    }
                } catch (e) { /* 目录不存在忽略 */ }
            }
        },

        loadConfig: function() {
            // 优先从 localStorage 读取已缓存的版本号（Capacitor 启动时由 App.getInfo() 写入）
            var self = this;
            var cached = null;
            try { cached = localStorage.getItem('cx_apk_version'); } catch(e) {}
            if (cached) {
                self.config.currentVersion = cached;
                console.log('[更新] 当前版本 (cached):', cached);
                return Promise.resolve();
            }
            // 降级：尝试相对路径 fetch（受启动网络门控）
            if (window.BK && !window.BK.shouldAllowNetworkRequest('first-install')) {
                console.log('[更新] 自动检查更新已关闭，跳过 loadConfig fetch');
                return Promise.resolve();
            }
            return fetch('./app_config.json', { cache: 'no-cache' })
                .then(function(response) {
                    if (!response.ok) throw new Error('HTTP ' + response.status);
                    return response.text();
                })
                .then(function(text) {
                    if (!text || !text.trim()) throw new Error('empty response');
                    var config = JSON.parse(text);
                    self.config.currentVersion = config.version;
                    console.log('[更新] 当前版本:', self.config.currentVersion);
                })
                .catch(function(error) { console.warn('[更新] 加载配置失败（已忽略）:', error.message || error); });
        },

        compareVersion: function(v1, v2) {
            if (v1 === '未知' || v2 === '未知') return null;
            var parts1 = v1.replace('v', '').split('.').map(function(n) { return parseInt(n) || 0; });
            var parts2 = v2.replace('v', '').split('.').map(function(n) { return parseInt(n) || 0; });
            for (var i = 0; i < Math.max(parts1.length, parts2.length); i++) {
                var p1 = parts1[i] || 0, p2 = parts2[i] || 0;
                if (p1 > p2) return 1;
                if (p1 < p2) return -1;
            }
            return 0;
        },

        downloadApk: async function(url, onProgress, onComplete, onError) {
            if (!window.Capacitor || !window.Capacitor.Plugins) {
                if (onError) onError(new Error('非 Capacitor 环境'));
                return;
            }
            
            var Filesystem = window.Capacitor.Plugins.Filesystem;
            if (!Filesystem) {
                if (onError) onError(new Error('Filesystem 插件未加载'));
                return;
            }
            
            var CapacitorHttp = getCapacitorHttp();
            var filename = url.split('/').pop();
            var saveAttempts = [
                { dir: 'EXTERNAL', path: 'Download/' + filename, name: 'Download 目录' },
                { dir: 'CACHE', path: 'downloads/' + filename, name: '缓存目录' },
                { dir: 'DATA', path: 'downloads/' + filename, name: '数据目录' }
            ];
            
            try {
                var blob, downloadUrl;
                var startDownloadTime = Date.now();
                
                // 确定下载 URL（多源测速选择最快线路）
                var isGitHubUrl = url.indexOf('github.com') !== -1 || url.indexOf('githubusercontent.com') !== -1;
                
                // 构建候选下载源列表
                var downloadSources = [{ name: '线路 1', url: url }];
                if (isGitHubUrl) {
                    // GitHub URL：追加镜像加速线路
                    this.config.mirrors.forEach(function(mirror, index) {
                        downloadSources.push({ name: '线路 ' + (index + 2), url: mirror + url });
                    });
                } else {
                    // CF/其他多源：收集所有同源镜像
                    var CLOUDFLARE_SERVERS = (window.CX_SERVERS && window.CX_SERVERS.cloudflare) || [];
                    var apkFile = url.split('/').pop();
                    CLOUDFLARE_SERVERS.forEach(function(serverUrl, index) {
                        var mirrorUrl = serverUrl.replace(/\/$/, '') + '/' + apkFile;
                        if (mirrorUrl !== url) {
                            downloadSources.push({ name: '镜像 ' + (index + 1), url: mirrorUrl });
                        }
                    });
                }

                if (downloadSources.length > 1) {
                    console.log('[APK下载] 多源可用，串行测速选择最快线路');
                    if (onProgress) onProgress('正在测速...', 0, 0, 0);
                    
                    // 串行测速：逐条线路 GET speedtest.bin，
                    // 每条独占带宽，耗时才真实
                    var stSize = this.config.speedtestSize || (300 * 1024);
                    var stPer100 = this.config.speedtestTimeoutPer100kb || 2;
                    var stFast = this.config.speedtestFastThreshold;
                    if (stFast === undefined || stFast === null) stFast = 500;
                    // 超时按文件大小比例：每 100KB 给 stPer100 秒，最低 3s
                    var stTimeout = Math.max(3, Math.round(stSize / 1024 / 100) * stPer100) * 1000;
                    var testResults = [];
                    for (var si = 0; si < downloadSources.length; si++) {
                        var source = downloadSources[si];
                        var testUrl = source.url.replace(/[^/]+$/, '') + 'speedtest.bin';
                        try {
                            var tResult = await new Promise(function(resolve) {
                                var tStart = Date.now();
                                var timer = setTimeout(function() {
                                    resolve({ ok: false, reason: 'timeout' });
                                }, stTimeout);
                                fetch(testUrl, { cache: 'no-cache' }).then(function(resp) {
                                    if (!resp.ok) { clearTimeout(timer); resolve({ ok: false, reason: 'HTTP ' + resp.status }); return; }
                                    resp.arrayBuffer().then(function() {
                                        clearTimeout(timer);
                                        resolve({ ok: true, time: Date.now() - tStart });
                                    }).catch(function(e) {
                                        clearTimeout(timer); resolve({ ok: false, reason: e.message });
                                    });
                                }).catch(function(e) {
                                    clearTimeout(timer); resolve({ ok: false, reason: e.message });
                                });
                            });
                            if (tResult.ok) {
                                console.log('[测速]', source.name, ':', tResult.time, 'ms');
                                testResults.push({ source: source, responseTime: tResult.time, success: true });
                                // 耗时低于阈值，足够快，提前结束
                                if (stFast > 0 && tResult.time <= stFast) {
                                    console.log('[测速] 耗时', tResult.time, 'ms ≤', stFast, 'ms，提前结束');
                                    break;
                                }
                            } else {
                                console.log('[测速]', source.name, ':', tResult.reason);
                            }
                        } catch(e) {
                            console.log('[测速]', source.name, ': 异常');
                        }
                    }
                    
                    var fastestResult = null;
                    testResults.forEach(function(r) {
                        if (!fastestResult || r.responseTime < fastestResult.responseTime) {
                            fastestResult = r;
                        }
                    });
                    
                    if (!fastestResult || !fastestResult.success) {
                        // 所有线路测速均失败，直接用第一个源下载
                        console.log('[APK下载] 测速全部失败，使用默认线路');
                        downloadUrl = url;
                    } else {
                        console.log('[APK下载] 选择:', fastestResult.source.name, '(', fastestResult.responseTime, 'ms)');
                        downloadUrl = fastestResult.source.url;
                    }
                } else {
                    downloadUrl = url;
                }
                
                // 下载文件
                console.log('[APK下载] 开始下载:', downloadUrl);
                if (onProgress) onProgress('正在下载...', 10, 0, 0);
                blob = await downloadFile(downloadUrl, onProgress);
                
                var downloadTime = ((Date.now() - startDownloadTime) / 1000).toFixed(1);
                console.log('[APK下载] 下载完成:', (blob.size / 1024 / 1024).toFixed(2), 'MB, 耗时:', downloadTime, 's');

                // 防御：服务器缺少 APK 时可能返回 HTML 错误页（很小的“坏包”），
                // APK 本质是 ZIP，正常应以 PK(0x50 0x4B) 开头，提前识别并明确报错
                var headBytes = new Uint8Array(0);
                try {
                    headBytes = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
                } catch (e) {}
                if (headBytes.length >= 2 && !(headBytes[0] === 0x50 && headBytes[1] === 0x4B)) {
                    throw new Error('下载到的不是 APK 安装包（服务器返回了网页，可能安装包未上传），请稍后重试');
                }
                
                if (onProgress) onProgress('下载完成，正在保存...', 80, 0, blob.size);
                
                var base64 = await blobToBase64(blob, function(progress) {
                    if (onProgress) onProgress('正在处理文件 (' + progress + '%)...', 80 + Math.round(progress * 0.1), 0, blob.size);
                });
                
                if (onProgress) onProgress('正在保存到本地...', 90, 0, blob.size);
                
                var fileUri = null, savedDir = null;
                for (var i = 0; i < saveAttempts.length; i++) {
                    try {
                        fileUri = await saveToFilesystem(saveAttempts[i].path, base64, saveAttempts[i].dir);
                        savedDir = saveAttempts[i].name;
                        console.log('[APK下载] 文件已保存到:', savedDir, fileUri);
                        break;
                    } catch (e) {
                        if (i === saveAttempts.length - 1) throw new Error('无法保存文件: ' + e.message);
                    }
                }
                
                if (!fileUri) throw new Error('文件保存失败');
                
                if (onProgress) onProgress('准备安装...', 95, 0, blob.size);
                
                // 安装 APK
                var installed = false;
                var ApkInstaller = window.Capacitor.Plugins && window.Capacitor.Plugins.ApkInstaller;
                
                if (ApkInstaller) {
                    try {
                        if (onProgress) onProgress('打开安装程序...', 98, 0, blob.size);
                        await ApkInstaller.install({ filePath: fileUri });
                        installed = true;
                    } catch (e) {
                        console.error('[APK安装] ApkInstaller 失败:', e);
                    }
                }
                
                if (!installed) {
                    alert('无法自动打开安装器\n\n文件已下载到: ' + savedDir + '\n文件: ' + filename + '\n\n请手动到文件管理器安装');
                }
                
                if (onProgress) onProgress('完成', 100, 0, blob.size);
                if (onComplete) onComplete();
                
            } catch (error) {
                console.error('[APK下载] 失败:', error);
                if (onError) onError(error);
            }
        }
    };

    // ==================== UI 工具函数 ====================
    
    // 获取主题颜色（从 CSS 变量实时读取当前主题色，确保跟随主题切换）
    function getTheme() {
        var s = getComputedStyle(document.documentElement);
        var brand = s.getPropertyValue('--brand').trim() || '#8B4513';
        var brandRgb = s.getPropertyValue('--brand-rgb').trim() || '139,69,19';
        var success = s.getPropertyValue('--success').trim() || '#6B7F4A';
        return {
            brand: brand,
            brandDark: brand,
            bg: brand,
            brandRgb: brandRgb,
            success: success,
            successDark: success
        };
    }
    
    // 实际运行版本：安装过热更时取热更版本（如 0.8.6），否则取安装包版本（如 0.8.0）。
    // 包更弹窗显示「当前版本」若只取安装包 versionName，0.8.6 用户会看到 0.8.0，以为版本先退回去了
    function preferRunningVersion(apkVersion) {
        try {
            if (window.CXHotUpdate && typeof window.CXHotUpdate.getState === 'function') {
                return Promise.resolve(window.CXHotUpdate.getState()).then(function(st) {
                    var av = (st && st.activeVersion) ? String(st.activeVersion) : '';
                    // 只认正式版号 X.Y.Z；开发版标签（如 0.9.1045-dev.3.abc）留给开发版通道处理，避免版本比较算出乱值
                    return /^\d+\.\d+\.\d+$/.test(av) ? av : apkVersion;
                }).catch(function() { return apkVersion; });
            }
        } catch (e) {}
        return Promise.resolve(apkVersion);
    }

    // 获取当前 APK 版本（异步）
    function getCurrentApkVersion() {
        return new Promise(function(resolve) {
            var cachedVersion = localStorage.getItem('cx_apk_version');
            
            if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App) {
                window.Capacitor.Plugins.App.getInfo().then(function(info) {
                    if (info.version) {
                        localStorage.setItem('cx_apk_version', info.version);
                        console.log('从 Capacitor 实时获取版本:', info.version, '包名:', info.id);
                        resolve(preferRunningVersion(info.version));
                    } else {
                        console.log('Capacitor 未返回版本号，使用缓存:', cachedVersion || '未知');
                        resolve(cachedVersion || '未知');
                    }
                }).catch(function(err) {
                    console.log('获取 Capacitor 版本失败:', err, '使用缓存:', cachedVersion || '未知');
                    resolve(cachedVersion || '未知');
                });
            } else {
                console.log('非 Capacitor 环境，当前版本:', cachedVersion || '未知');
                resolve(cachedVersion || '未知');
            }
        });
    }
    
    // 格式化速率（KB/s 或 MB/s）
    function formatSpeed(speedKB) {
        if (speedKB >= 1024) return (speedKB / 1024).toFixed(1) + ' MB/s';
        return speedKB + ' KB/s';
    }
    
    // APK 下载进度对话框
    var _apkDlBackStack = false;
    var _apkDlBackFn = null;
    function showApkDownloadProgress(message, progress, speed, downloaded) {
        var THEME = getTheme();
        var dialogId = 'apkDownloadProgressDialog';
        var oldDialog = document.getElementById(dialogId);
        if (oldDialog) oldDialog.remove();

        var html = '<div style="position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: var(--overlay-strong); z-index: 10001; display: flex; align-items: center; justify-content: center; padding: 20px;" id="' + dialogId + '">';
        html += '<div style="background: var(--surface); border-radius: 12px; padding: 24px; max-width: 400px; width: 100%;">';
        html += '<h3 style="color: ' + THEME.brand + '; margin-bottom: 15px; font-size:16px; text-align: center;">📱 正在下载 APK</h3>';
        html += '<p style="color: var(--text-color); margin-bottom: 10px; text-align: center; font-size:14px;" id="apkProgressMessage">' + message + '</p>';

        html += '<p style="color: var(--text-muted); margin-bottom: 15px; text-align: center; font-size:14px;" id="apkProgressInfo">';
        if (speed > 0) html += '速度: ' + formatSpeed(speed);
        if (downloaded > 0) {
            if (speed > 0) html += ' | ';
            html += '已下载: ' + (downloaded / 1024 / 1024).toFixed(2) + ' MB';
        }
        html += '</p>';

        html += '<div style="background: var(--surface-alt); border-radius: 10px; height: 20px; overflow: hidden; margin-bottom: 10px;">';
        html += '<div id="apkProgressBar" style="background: ' + THEME.brand + '; height: 100%; width: ' + progress + '%; transition: width 0.3s;"></div>';
        html += '</div>';

        html += '<p style="color: var(--text-muted); text-align: center; font-size:14px;" id="apkProgressPercent">' + progress + '%</p>';
        html += '</div></div>';

        document.body.insertAdjacentHTML('beforeend', html);
        window.CX.lockOverlayScroll(document.getElementById(dialogId));

        // 注册到 backStack，防止下载期间系统返回键触发页面级导航
        if (!_apkDlBackStack && window.CX && window.CX.backStack) {
            _apkDlBackFn = function() {
                _apkDlBackStack = false;
                closeApkDownloadProgress();
            };
            window.CX.backStack.push(_apkDlBackFn);
            _apkDlBackStack = true;
        }
    }
    
    function updateApkDownloadProgress(message, progress, speed, downloaded) {
        var msgEl = document.getElementById('apkProgressMessage');
        var barEl = document.getElementById('apkProgressBar');
        var pctEl = document.getElementById('apkProgressPercent');
        var infoEl = document.getElementById('apkProgressInfo');
        
        if (msgEl) msgEl.textContent = message;
        if (barEl) barEl.style.width = progress + '%';
        if (pctEl) pctEl.textContent = progress + '%';
        
        if (infoEl) {
            var info = '';
            if (speed > 0) info += '速度: ' + formatSpeed(speed);
            if (downloaded > 0) {
                if (info) info += ' | ';
                info += '已下载: ' + (downloaded / 1024 / 1024).toFixed(2) + ' MB';
            }
            infoEl.textContent = info || ' ';
        }
    }
    
    function closeApkDownloadProgress() {
        var dialog = document.getElementById('apkDownloadProgressDialog');
        if (dialog) dialog.remove();
        if (_apkDlBackStack && window.CX && window.CX.backStack) {
            _apkDlBackStack = false;
            if (_apkDlBackFn && window.CX.backStack.remove) {
                window.CX.backStack.remove(_apkDlBackFn);
            } else {
                window.CX.backStack.pop();
            }
        }
    }
    
    // 显示 APK 更新对话框
    function showApkUpdateDialog(release, apk, currentVersion, comparison) {
        var THEME = getTheme();
        var latestVersion = release.tag_name;
        var isVersionUnknown = (currentVersion === '未知');

        // 内部 box（外层遮罩由 CX.openDialog 统一创建）
        var html = '<div style="background: var(--surface); border-radius: 12px; padding: 24px; max-width: 400px; width: 100%; max-height: 80vh; overflow-y: auto;">';

        if (isVersionUnknown) {
            html += '<h3 style="color: ' + THEME.brand + '; margin-bottom: 15px; font-size:16px; text-align: center;">📱 APK 下载</h3>';
        } else if (comparison > 0) {
            html += '<h3 style="color: ' + THEME.brand + '; margin-bottom: 15px; font-size:16px; text-align: center;">🎉 发现新版本</h3>';
        } else if (comparison === 0) {
            html += '<h3 style="color: ' + THEME.success + '; margin-bottom: 15px; font-size:16px; text-align: center;">✅ 已是最新版本</h3>';
        } else {
            html += '<h3 style="color: ' + THEME.brand + '; margin-bottom: 15px; font-size:16px; text-align: center;">📱 版本信息</h3>';
        }

        html += '<div style="color: var(--text-color); margin-bottom: 20px; font-size:14px; line-height: 1.6;">';
        html += '<p style="margin-bottom: 10px;">';
        html += '<strong>当前版本：</strong>' + (isVersionUnknown ? '未知' : 'v' + currentVersion) + '<br>';
        html += '<strong>最新版本：</strong>' + latestVersion;
        html += '</p>';

        if (isVersionUnknown) {
            html += '<div style="background: var(--surface-alt); padding: 10px; border-radius: 8px; font-size:14px; text-align: center; color: var(--warning); margin-bottom: 15px;">';
            html += '⚠️ 无法获取当前版本号<br>建议下载最新版本';
            html += '</div>';
        } else if (comparison === 0) {
            html += '<div style="background: var(--surface-alt); padding: 10px; border-radius: 8px; font-size:14px; text-align: center; color: ' + THEME.success + '; margin-bottom: 15px;">';
            html += '✨ 您使用的已经是最新版本';
            html += '</div>';
        } else if (comparison > 0) {
            html += '<div style="background: var(--surface-alt); padding: 10px; border-radius: 8px; font-size:14px; text-align: center; color: var(--warning); margin-bottom: 15px;">';
            html += '🎉 发现新版本可更新';
            html += '</div>';
        } else if (comparison < 0) {
            html += '<div style="background: var(--surface-alt); padding: 10px; border-radius: 8px; font-size:14px; text-align: center; color: var(--warning); margin-bottom: 15px;">';
            html += '⚠️ 您的版本比最新版本还新（测试版）';
            html += '</div>';
        }

        // 按钮
        var sizeText = apk ? ' (' + (apk.size / 1024 / 1024).toFixed(1) + ' MB)' : '';
        if (isVersionUnknown || comparison > 0) {
            var btnText = isVersionUnknown ? '💾 立即下载' : '💾 立即更新';
            html += '<button style="width: 100%; padding: 12px; margin-bottom: 10px; background: ' + THEME.success + '; color: var(--brand-text); border: none; border-radius: 8px; font-size:15px; font-weight: 600; cursor: pointer;" onclick="window.AppUpdate.downloadApkWithUI(\'' + apk.browser_download_url + '\')">';
            html += btnText + sizeText;
            html += '</button>';
        } else {
            html += '<button style="width: 100%; padding: 12px; margin-bottom: 10px; background: ' + THEME.brand + '; color: var(--brand-text); border: none; border-radius: 8px; font-size:15px; font-weight: 600; cursor: pointer;" onclick="window.AppUpdate.downloadApkWithUI(\'' + apk.browser_download_url + '\')">';
            html += '💾 重新下载' + sizeText;
            html += '</button>';
        }

        html += '</div>';
        html += '<button id="apkUpdateDialogCloseBtn" style="width: 100%; padding: 12px; background: var(--surface-alt); color: var(--text-muted); border: none; border-radius: 8px; font-size:15px; font-weight: 600; cursor: pointer;">关闭</button>';
        html += '</div>';

        var dlg = window.CX.openDialog({ id: 'apkUpdateDialog', html: html });
        if (!dlg) return;
        document.getElementById('apkUpdateDialogCloseBtn').addEventListener('click', dlg.close);
    }
    
    // ==================== 公开接口 ====================
    
    AppUpdate.getCurrentVersion = getCurrentApkVersion;
    
    // 带 UI 的下载 APK 函数
    AppUpdate.downloadApkWithUI = function(url) {
        console.log('[APK下载] 开始下载:', url);
        
        if (!window.Capacitor || !window.Capacitor.Plugins) {
            console.log('[APK下载] 非 Capacitor 环境，使用浏览器下载');
            var link = document.createElement('a');
            link.href = url;
            link.download = url.split('/').pop();
            link.style.display = 'none';
            document.body.appendChild(link);
            link.click();
            setTimeout(function() {
                document.body.removeChild(link);
            }, 100);
            return;
        }
        
        if (!window.AppUpdate) {
            alert('AppUpdate 模块未加载');
            return;
        }
        
        showApkDownloadProgress('正在准备下载...', 0, 0, 0);
        
        window.AppUpdate.downloadApk(
            url,
            function(message, progress, speed, downloaded) {
                updateApkDownloadProgress(message, progress, speed, downloaded);
            },
            function() {
                setTimeout(function() {
                    closeApkDownloadProgress();
                }, 500);
            },
            function(error) {
                closeApkDownloadProgress();
                if (confirm('APK 下载失败\n\n' + error.message + '\n\n是否在浏览器中打开下载链接？')) {
                    window.open(url, '_blank');
                }
            }
        );
    };
    
    // ——————————————————————————————————
    // Changelog 辅助函数
    // ——————————————————————————————————

    // 从服务器 fetch changelog.json，失败时返回 null
    function fetchChangelog(serverUrl) {
        return fetch(serverUrl.replace(/\/$/, '') + '/changelog.json?t=' + Date.now(), { cache: 'no-cache' })
            .then(function(resp) { return resp.ok ? resp.json() : null; })
            .catch(function() { return null; });
    }

    // 并发竞速拉取 changelog.json，首个成功者获胜（需 raceFastest 工具）
    function fetchChangelogRace(serverUrls) {
        if (!serverUrls || !serverUrls.length) return Promise.resolve(null);
        if (!window.CX || !window.CX.cxFetch) {
            // 工具未加载时降级为顺序取首个
            var chain = Promise.resolve(null);
            serverUrls.forEach(function(u) {
                chain = chain.then(function(v) { return v || fetchChangelog(u); });
            });
            return chain;
        }
        var ts = Date.now();
        var urls = serverUrls.map(function(u) { return u.replace(/\/$/, '') + '/changelog.json?t=' + ts; });
        return window.CX.cxFetch(urls, {
            fetchOptions: { cache: 'no-cache' },
            timeout: 8000,
            logPrefix: '[changelog]',
            group: 'cf',
            persist: true,
            validate: function(r) { return r && r.ok; },
            transform: function(r) {
                return r.json().then(function(data) {
                    // 内容校验：changelog 应为对象类型，非对象（如 CDN 错误页 JSON）视为无效
                    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('invalid changelog.json');
                    return data;
                });
            }
        }).then(function(result) { return result.value; }).catch(function() { return null; });
    }

    // 筛选 fromVer < v <= toVer 的版本列表，版本号倒序
    function getVersionsBetween(changelog, fromVer, toVer) {
        if (!changelog) return [];
        var from = fromVer.replace('v', '');
        var to = toVer.replace('v', '');
        return Object.keys(changelog).filter(function(v) {
            return AppUpdate.compareVersion(v, from) > 0 && AppUpdate.compareVersion(v, to) <= 0;
        }).sort(function(a, b) {
            var c = AppUpdate.compareVersion(b, a);
            return c > 0 ? -1 : (c < 0 ? 1 : 0);
        });
    }

    // 渲染单版本 changelog HTML
    function renderSingleVersionHtml(version, entry) {
        var THEME = getTheme();
        var html = '<div style="margin-bottom:12px;padding-bottom:12px;border-bottom:1px solid var(--border);">';
        html += '<div style="font-weight:600;color:' + THEME.brand + ';margin-bottom:5px;">v' + version;
        if (entry.date) html += ' <span style="font-weight:400;color:var(--text-muted);font-size:14px;">' + entry.date + '</span>';
        html += '</div>';
        if (entry['new'] && entry['new'].length) {
            html += '<div style="margin-bottom:3px;"><span style="color:var(--success);font-size:14px;font-weight:600;">✨ 新增</span>';
            html += '<ul style="margin:2px 0 0 14px;padding:0;font-size:14px;color:var(--text-color);">';
            entry['new'].forEach(function(item) { html += '<li>' + item + '</li>'; });
            html += '</ul></div>';
        }
        if (entry['opt'] && entry['opt'].length) {
            html += '<div style="margin-bottom:3px;"><span style="color:var(--brand);font-size:14px;font-weight:600;">⚡ 优化</span>';
            html += '<ul style="margin:2px 0 0 14px;padding:0;font-size:14px;color:var(--text-color);">';
            entry['opt'].forEach(function(item) { html += '<li>' + item + '</li>'; });
            html += '</ul></div>';
        }
        if (entry['fix'] && entry['fix'].length) {
            html += '<div style="margin-bottom:3px;"><span style="color:var(--danger);font-size:14px;font-weight:600;">🔧 修复</span>';
            html += '<ul style="margin:2px 0 0 14px;padding:0;font-size:14px;color:var(--text-color);">';
            entry['fix'].forEach(function(item) { html += '<li>' + item + '</li>'; });
            html += '</ul></div>';
        }
        html += '</div>';
        return html;
    }

    // 填充对话框 changelog（两面板版本）
    // comparison > 0：更新内容内联区显示 (currentVer, latestVer] 区间
    // 历史版本面板显示 <= currentVer 的版本
    function fillChangelogPanel(dialogId, changelog, currentVer, latestVer, comparison) {
        var clInline    = document.getElementById(dialogId + '-cl-inline');
        var histContent = document.getElementById(dialogId + '-hist-content');
        var histBtn     = document.getElementById(dialogId + '-hist-btn');

        var currentClean = currentVer.replace('v', '');
        var latestClean  = latestVer.replace('v', '');

        // 更新内容内联区（仅 comparison > 0 时填充）
        if (comparison > 0 && clInline) {
            var displayVersions = getVersionsBetween(changelog, currentClean, latestClean);
            if (displayVersions.length > 0) {
                var html = '';
                if (displayVersions.length > 1) {
                    html += '<div style="margin-bottom:8px;font-size:14px;color:var(--text-muted);">本次更新包含以下版本：</div>';
                }
                displayVersions.forEach(function(v) {
                    if (changelog[v]) html += renderSingleVersionHtml(v, changelog[v]);
                });
                clInline.innerHTML = html;
            } else {
                clInline.innerHTML = '<div style="color:var(--text-muted);font-size:14px;text-align:center;padding:4px 0;">暂无更新说明</div>';
            }
            clInline.style.display = 'block';
        }

        // 历史版本面板（<= currentVer），倒序，每次显示 5 条
        var historyVersions = Object.keys(changelog).filter(function(v) {
            return AppUpdate.compareVersion(v, currentClean) <= 0;
        }).sort(function(a, b) {
            return AppUpdate.compareVersion(b, a); // 倒序：最新在前
        });
        if (histContent && historyVersions.length > 0) {
            var _PAGE = 5;
            var _histShown = 0;
            function _renderHistPage() {
                var end = Math.min(_histShown + _PAGE, historyVersions.length);
                var frag = '';
                for (var i = _histShown; i < end; i++) {
                    if (changelog[historyVersions[i]]) frag += renderSingleVersionHtml(historyVersions[i], changelog[historyVersions[i]]);
                }
                _histShown = end;
                var oldMore = histContent.querySelector('.hist-more-btn');
                if (oldMore) histContent.removeChild(oldMore);
                var tmp = document.createElement('div');
                tmp.innerHTML = frag;
                while (tmp.firstChild) histContent.appendChild(tmp.firstChild);
                if (_histShown < historyVersions.length) {
                    var moreBtn = document.createElement('button');
                    moreBtn.className = 'hist-more-btn';
                    moreBtn.style.cssText = 'width:100%;padding:9px;background:var(--surface-alt);color:var(--text-muted);border:1px solid var(--border);border-radius:6px;font-size:15px;font-weight:600;cursor:pointer;margin-top:4px;';
                    moreBtn.textContent = '更多（还有 ' + (historyVersions.length - _histShown) + ' 个版本）';
                    moreBtn.onclick = _renderHistPage;
                    histContent.appendChild(moreBtn);
                }
            }
            _renderHistPage();
            if (histBtn) histBtn.style.display = 'block';
        }
    }

    // 创建通用更新对话框（两面板：主面板 / 历史版本）
    function createUpdateDialog(dialogId, title, statusId, btnId) {
        var THEME = getTheme();

        // 内部 box + 两面板（外层遮罩由 CX.openDialog 统一创建）
        var html = '<div style="background:var(--surface);border-radius:12px;max-width:400px;width:100%;max-height:88vh;overflow:hidden;">';

        // ── 主面板 ──
        html += '<div id="' + dialogId + '-panel-main" style="display:block;">';
        html += '<div style="padding:20px 20px 16px;overflow-y:auto;max-height:88vh;">';
        html += '<h3 style="color:' + THEME.brand + ';margin-bottom:14px;font-size:16px;text-align:center;">' + title + '</h3>';
        html += '<div style="padding:14px;background:var(--surface-alt);border-radius:8px;border:1px solid var(--border);margin-bottom:12px;">';
        html += '<div id="' + statusId + '" style="color:var(--text-color);font-size:14px;line-height:1.7;">正在检查...</div>';
        html += '<button id="' + btnId + '" style="display:none;width:100%;padding:10px;margin-top:10px;background:' + THEME.brand + ';color:var(--brand-text);border:none;border-radius:6px;font-size:15px;font-weight:600;cursor:pointer;">立即更新应用</button>';
        html += '</div>';
        html += '<div id="' + dialogId + '-cl-inline" style="display:none;background:var(--surface-alt);border:1px solid var(--border);border-radius:8px;padding:12px 14px;margin-bottom:12px;overflow-y:auto;max-height:260px;font-size:14px;"></div>';
        html += '<button id="' + dialogId + '-hist-btn" style="display:none;width:100%;padding:9px 14px;margin-bottom:12px;background:var(--surface-alt);color:var(--text-muted);border:1px solid var(--border);border-radius:6px;font-size:14px;font-weight:500;cursor:pointer;text-align:left;">📖 历史版本 ›</button>';
        html += '<button id="' + dialogId + '-close" style="width:100%;padding:11px;background:var(--surface-alt);color:var(--text-muted);border:none;border-radius:8px;font-size:15px;font-weight:600;cursor:pointer;">关闭</button>';
        html += '</div></div>'; // end panel-main

        // ── 历史版本面板 ──
        html += '<div id="' + dialogId + '-panel-hist" style="display:none;">';
        html += '<div style="padding:12px 16px;border-bottom:1px solid var(--border);display:flex;align-items:center;">';
        html += '<button id="' + dialogId + '-hist-back" style="background:none;border:none;color:' + THEME.brand + ';font-size:14px;font-weight:600;cursor:pointer;padding:4px 10px 4px 0;">← 返回</button>';
        html += '<span style="font-size:14px;font-weight:600;color:var(--heading);">📖 历史版本</span>';
        html += '</div>';
        html += '<div id="' + dialogId + '-hist-content" style="padding:14px 16px;overflow-y:auto;max-height:calc(88vh - 50px);font-size:14px;"></div>';
        html += '</div>'; // end panel-hist

        html += '</div>'; // end box

        var dlg = window.CX.openDialog({ id: dialogId, html: html });
        if (!dlg) return function() {};

        // ── 面板切换 ──
        var _panel = 'main';
        var _subPanelBackFn = null;

        function _show(name) {
            ['main', 'hist'].forEach(function(p) {
                var el = document.getElementById(dialogId + '-panel-' + p);
                if (el) el.style.display = (p === name) ? 'block' : 'none';
            });
            _panel = name;
        }

        // 进入子面板：向 CX.backStack 注册一条「回主面板」回调
        function _navTo(name) {
            _subPanelBackFn = function() { _show('main'); };
            window.CX.backStack.push(_subPanelBackFn);
            _show(name);
        }

        // 关闭对话框：若在子面板先消耗子面板 backStack 记录，再调 openDialog 的 close
        function _close() {
            if (_panel !== 'main') {
                if (_subPanelBackFn && window.CX.backStack.remove) {
                    window.CX.backStack.remove(_subPanelBackFn);
                } else {
                    window.CX.backStack.pop();
                }
            }
            dlg.close();
        }

        // 绑定按钮事件
        var el;
        el = document.getElementById(dialogId + '-hist-btn');
        if (el) el.onclick = function() { _navTo('hist'); };
        el = document.getElementById(dialogId + '-hist-back');
        if (el) el.onclick = function() { history.back(); };
        el = document.getElementById(dialogId + '-close');
        if (el) el.onclick = _close;

        return _close;
    }
    
    // 处理版本比较结果并更新 UI
    function handleVersionComparison(statusEl, btnEl, comparison, currentVersion, latestVersion, sizeText, downloadUrl) {
        var currentClean = currentVersion.replace('v', '');
        var latestClean = latestVersion.replace('v', '');
        
        if (comparison > 0) {
            statusEl.innerHTML = '✅ 发现新版本<br>当前: v' + currentClean + '<br>最新: v' + latestClean + sizeText;
            btnEl.style.display = 'block';
            btnEl.textContent = '立即更新' + sizeText;
            btnEl.onclick = function() {
                console.log('[APK更新] 开始下载:', downloadUrl);
                AppUpdate.downloadApkWithUI(downloadUrl);
            };
        } else if (comparison === 0) {
            statusEl.innerHTML = '✅ 已是最新版本<br>版本: v' + currentClean;
            btnEl.style.display = 'block';
            btnEl.textContent = '重新下载' + sizeText;
            btnEl.onclick = function() {
                console.log('[APK更新] 重新下载:', downloadUrl);
                AppUpdate.downloadApkWithUI(downloadUrl);
            };
        } else if (comparison === null) {
            statusEl.innerHTML = '⚠️ 无法比较版本<br>当前: ' + currentVersion + '<br>最新: v' + latestClean;
            btnEl.style.display = 'block';
            btnEl.textContent = '下载最新版' + sizeText;
            btnEl.onclick = function() {
                console.log('[APK更新] 下载最新版:', downloadUrl);
                AppUpdate.downloadApkWithUI(downloadUrl);
            };
        } else {
            statusEl.innerHTML = '当前: v' + currentClean + '<br>远程: v' + latestClean;
        }
    }
    
    // Cloudflare 更新检查
    AppUpdate.showCloudflareUpdateDialog = function(options) {
        // 统一更新由共享模块处理；forceLegacy 用于用户确认后的整包更新
        if (window.CXHotUpdate && !(options && options.forceLegacy)) {
            if (typeof window.CXHotUpdate.checkForUpdates === 'function') {
                window.CXHotUpdate.checkForUpdates({ manual: true });
            }
            return;
        }
        var CLOUDFLARE_SERVERS = (window.CX_SERVERS && window.CX_SERVERS.cloudflare) || [];
        
        console.log('[更新检查] 显示 Cloudflare 更新对话框');
        
        createUpdateDialog('cloudflareUpdateDialog', '🔄 检查更新', 'cfCheckStatus', 'cfUpdateBtn');
        
        var statusEl = document.getElementById('cfCheckStatus');
        var btnEl = document.getElementById('cfUpdateBtn');
        
        if (!statusEl || !btnEl) {
            console.error('[更新检查] 找不到状态元素');
            return;
        }
        
        getCurrentApkVersion().then(function(currentVersion) {
            statusEl.innerHTML = '当前版本: ' + currentVersion + '<br>正在检查远程版本...';

            // 并发竞速所有 CF 服务器，首个成功者获胜（raceFastest 工具）
            var ts = Date.now();
            var urls = CLOUDFLARE_SERVERS.map(function(serverUrl) {
                return serverUrl.replace(/\/$/, '') + '/version.json?t=' + ts;
            });
            console.log('[更新检查] 并发竞速 ' + urls.length + ' 个 CF 服务器');

            if (!window.CX || !window.CX.cxFetch) {
                statusEl.innerHTML = '❌ cxFetch 工具未加载';
                return;
            }

            return window.CX.cxFetch(urls, {
                fetchOptions: { cache: 'no-cache' },
                timeout: 10000,
                logPrefix: '[更新检查]',
                group: 'cf',
                persist: true,
                validate: function(r) { return r && r.ok; },
                transform: function(r) {
                    return r.json().then(function(data) {
                        // 内容校验放入 transform：200 但 JSON 无 version/apk_version 字段（如 CDN 错误页）
                        // 在 transform 中 throw 让 cxFetch 感知 → 清除记忆 → 重新竞速
                        if (!data || (data.version === undefined && data.apk_version === undefined)) throw new Error('invalid version.json');
                        return data;
                    });
                }
            }).then(function(result) {
                var serverUrl = CLOUDFLARE_SERVERS[result.idx];
                var versionInfo = result.value;
                console.log('[更新检查] 命中: 镜像 #' + (result.idx + 1) + ' (' + serverUrl + ')');
                return { serverUrl: serverUrl, versionInfo: versionInfo };
            }).then(function(result) {
                var serverUrl = result.serverUrl;
                var versionInfo = result.versionInfo;

                var latestVersion = versionInfo.apk_version || versionInfo.version || '未知';
                var apkFile = versionInfo.apk_file || ('bible-v' + latestVersion + '.apk');
                var apkSize = versionInfo.apk_size;

                var currentVersionClean = currentVersion.replace('v', '');
                var latestVersionClean = latestVersion.replace('v', '');

                var downloadUrl = serverUrl.replace(/\/$/, '') + '/' + apkFile;
                var comparison = AppUpdate.compareVersion(latestVersionClean, currentVersionClean);
                var sizeText = apkSize ? ' (' + (apkSize / 1024 / 1024).toFixed(1) + ' MB)' : '';

                handleVersionComparison(statusEl, btnEl, comparison, currentVersion, latestVersion, sizeText, downloadUrl);

                // 发现新版本时预显示 changelog 加载占位
                if (comparison > 0) {
                    var clInline = document.getElementById('cloudflareUpdateDialog-cl-inline');
                    if (clInline) {
                        clInline.style.display = 'block';
                        clInline.innerHTML = '<div style="color:var(--text-muted);font-size:14px;text-align:center;padding:4px 0;">📋 正在加载更新内容...</div>';
                    }
                }

                // 并行获取 changelog（也使用竞速），不阻塞主流程
                fetchChangelogRace(CLOUDFLARE_SERVERS).then(function(changelog) {
                    if (changelog) fillChangelogPanel('cloudflareUpdateDialog', changelog, currentVersion, latestVersion, comparison);
                });
            }).catch(function(error) {
                statusEl.innerHTML = '❌ 所有服务器均无法访问';
                console.error('[更新检查] 所有服务器均失败:', error.message);
            });
        }).catch(function(error) {
            console.error('[更新检查] 失败:', error);
            if (!statusEl.innerHTML.includes('❌')) {
                statusEl.innerHTML = '❌ 检查失败: ' + error.message;
            }
        });
    };
    
    // GitHub 更新检查
    AppUpdate.showGitHubUpdateDialog = function() {
        var GITHUB_API_URL = (window.CX_SERVERS && window.CX_SERVERS.githubApi) || '';
        if (!GITHUB_API_URL) { console.error('[\u66f4\u65b0\u68c0\u67e5] githubApi \u672a\u914d\u7f6e'); return; }
        
        console.log('[更新检查] 显示 GitHub 更新对话框');
        
        createUpdateDialog('githubUpdateDialog', '🔄 检查更新 (GitHub)', 'ghCheckStatus', 'ghUpdateBtn');
        
        var statusEl = document.getElementById('ghCheckStatus');
        var btnEl = document.getElementById('ghUpdateBtn');
        
        if (!statusEl || !btnEl) {
            console.error('[更新检查] 找不到状态元素');
            return;
        }
        
        getCurrentApkVersion().then(function(currentVersion) {
            statusEl.innerHTML = '当前版本: ' + currentVersion + '<br>正在检查远程版本...';
            
            return fetch(GITHUB_API_URL)
                .then(function(response) {
                    if (!response.ok) throw new Error('HTTP ' + response.status);
                    return response.json();
                })
                .then(function(release) {
                    var apk = release.assets.find(function(a) {
                        return a.name.endsWith('.apk');
                    });
                    
                    if (!apk) {
                        statusEl.innerHTML = '❌ 未找到 APK 文件';
                        return;
                    }
                    
                    var latestVersion = release.tag_name;
                    var comparison = AppUpdate.compareVersion(latestVersion.replace('v', ''), currentVersion.replace('v', ''));
                    var sizeText = ' (' + (apk.size / 1024 / 1024).toFixed(1) + ' MB)';

                    handleVersionComparison(statusEl, btnEl, comparison, currentVersion, latestVersion, sizeText, apk.browser_download_url);

                    // 发现新版本时预显示 changelog 加载占位
                    if (comparison > 0) {
                        var clInline = document.getElementById('githubUpdateDialog-cl-inline');
                        if (clInline) {
                            clInline.style.display = 'block';
                            clInline.innerHTML = '<div style="color:var(--text-muted);font-size:14px;text-align:center;padding:4px 0;">📋 正在加载更新内容...</div>';
                        }
                    }

                    // 从 Cloudflare 服务器获取 changelog（GitHub API 不提供，使用 raceFastest 并发竞速）
                    var CL_SERVERS = (window.CX_SERVERS && window.CX_SERVERS.cloudflare) || [];
                    fetchChangelogRace(CL_SERVERS).then(function(changelog) {
                        if (changelog) fillChangelogPanel('githubUpdateDialog', changelog, currentVersion, latestVersion, comparison);
                    }).catch(function() {});
                });
        }).catch(function(error) {
            console.error('[更新检查] 失败:', error);
            statusEl.innerHTML = '❌ 检查失败: ' + error.message;
        });
    };
    
    // PWA 更新检查对话框
    AppUpdate.showPwaUpdateDialog = function(options) {
        // 统一更新由共享模块处理；forceLegacy 用于用户确认后的整包更新
        if (window.CXHotUpdate && !(options && options.forceLegacy)) {
            var hotStatus = (options && options.statusEl) || null;
            if (typeof window.CXHotUpdate.checkForUpdates === 'function') {
                window.CXHotUpdate.checkForUpdates({ manual: true, statusEl: hotStatus });
            }
            return;
        }
        var root = (options && options.root) || './';
        var extStatusEl = (options && options.statusEl) || null;

        console.log('[更新检查] 显示 PWA 更新对话框');

        var closeDialog = createUpdateDialog('pwaUpdateDialog', '🔄 检查更新', 'pwaCheckStatus', 'pwaUpdateBtn');

        var statusEl = document.getElementById('pwaCheckStatus');
        var btnEl    = document.getElementById('pwaUpdateBtn');
        if (!statusEl || !btnEl) return;

        var currentVersion = '';
        try { currentVersion = localStorage.getItem('cx_pwa_version') || ''; } catch(e) {}

        statusEl.innerHTML = (currentVersion ? '当前版本: v' + currentVersion + '<br>' : '') + '正在检查远程版本...';

        // AbortController 超时控制：黑洞网络下 8s 超时，避免一直转圈（与 theme-toggle.js 反馈推送同一惯例）
        var ctrl = ('AbortController' in window) ? new AbortController() : null;
        var timedOut = false;
        var timer = ctrl ? setTimeout(function() { timedOut = true; ctrl.abort(); }, 8000) : null;

        fetch(root + 'version.json?t=' + Date.now(), { cache: 'no-cache', signal: ctrl ? ctrl.signal : undefined })
            .then(function(r) { clearTimeout(timer); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
            .then(function(v) {
                var remoteVersion = v.version || v.apk_version || '';
                var comparison = currentVersion
                    ? AppUpdate.compareVersion(remoteVersion, currentVersion)
                    : 1; // 无本地版本 = 视为有更新

                if (comparison <= 0 && currentVersion) {
                    // 已是最新
                    statusEl.innerHTML = '✅ 已是最新版本<br>版本: v' + remoteVersion;
                    if (extStatusEl) { extStatusEl.textContent = '✓ 已是最新版本 v' + remoteVersion; extStatusEl.className = 'cache-status success'; }
                    btnEl.style.display = 'block';
                    btnEl.textContent = '强制重新加载';
                    btnEl.onclick = function() {
                        closeDialog();
                        var steps = [];
                        if ('caches' in window) {
                            steps.push(caches.keys().then(function(keys) {
                                return Promise.all(keys.filter(function(k) { return k.indexOf('cx-') === 0; }).map(function(k) { return caches.delete(k); }));
                            }));
                        }
                        try { localStorage.removeItem('cx_pwa_version'); } catch(ex) {}
                        try { localStorage.removeItem('cx_all_cached'); } catch(ex) {}
                        if (window.CX && window.CX.errorLog) window.CX.errorLog.clear();

                        Promise.all(steps).then(function() {
                            // 激活等待中的新版 SW（若有），与「立即更新」一致
                            if (window.__cxSwWaiting) {
                                window.__cxUpdateInProgress = true;
                                try { window.__cxSwWaiting.postMessage({type:'SKIP_WAITING'}); } catch(ex){}
                                window.__cxSwWaiting = null;
                                // controllerchange 会负责 reload，设超时兜底防止事件不触发
                                setTimeout(function() {
                                    if (window.__cxUpdateInProgress) {
                                        window.__cxUpdateInProgress = false;
                                        window.location.replace(root + 'index.html');
                                    }
                                }, 3000);
                            } else {
                                window.location.replace(root + 'index.html');
                            }
                        });
                    };
                } else {
                    // 有新版本
                    var currentClean = (currentVersion || '').replace('v', '');
                    var remoteClean  = remoteVersion.replace('v', '');
                    statusEl.innerHTML = '✅ 发现新版本<br>' +
                        (currentClean ? '当前: v' + currentClean + '<br>' : '') +
                        '最新: v' + remoteClean;
                    if (extStatusEl) { extStatusEl.textContent = '发现新版本 v' + remoteVersion; extStatusEl.className = 'cache-status'; }

                    // 预显示 changelog 加载占位
                    var clInline = document.getElementById('pwaUpdateDialog-cl-inline');
                    if (clInline) {
                        clInline.style.display = 'block';
                        clInline.innerHTML = '<div style="color:var(--text-muted);font-size:14px;text-align:center;padding:4px 0;">📋 正在加载更新内容...</div>';
                    }

                    btnEl.style.display = 'block';
                    btnEl.textContent = '立即更新';
                    btnEl.onclick = function() {
                        btnEl.disabled = true;
                        statusEl.textContent = '正在缓存更新...';
                        if (extStatusEl) { extStatusEl.textContent = '正在缓存更新...'; extStatusEl.className = 'cache-status'; }
                        window.CX.pwaCache.install('update', function(ratio, done, total) {
                            statusEl.textContent = '正在缓存更新 ' + done + '/' + total + '...';
                        }, remoteVersion).then(function(res) {
                            if (res.failed) throw new Error(res.failed + ' 个资源缓存失败');
                            window.location.reload();
                        }).catch(function(err) {
                            console.error('[PWA 更新] 更新失败', err);
                            statusEl.textContent = '❌ 更新失败：' + (err.message || '未知错误') + '，请重试';
                            if (extStatusEl) { extStatusEl.textContent = statusEl.textContent; extStatusEl.className = 'cache-status error'; }
                            btnEl.disabled = false;
                        });
                    };
                }

                // 异步填充 changelog，不阻塞主流程（使用竞速多节点拉取）
                var CL_SERVERS = (window.CX_SERVERS && window.CX_SERVERS.cloudflare) || [];
                fetchChangelogRace(CL_SERVERS.length ? CL_SERVERS : [root]).then(function(changelog) {
                    if (changelog) fillChangelogPanel('pwaUpdateDialog', changelog, currentVersion || '0', remoteVersion, comparison);
                });
            })
            .catch(function(e) {
                clearTimeout(timer);
                var msg;
                if (timedOut || (e && e.name === 'AbortError')) {
                    msg = '检查超时，请检查网络后重试';
                } else if (e instanceof TypeError) {
                    msg = '网络不可用，请检查网络后重试';
                } else {
                    msg = '检查失败: ' + ((e && e.message) || '未知错误');
                }
                statusEl.innerHTML = '❌ ' + msg;
                if (extStatusEl) { extStatusEl.textContent = msg; extStatusEl.className = 'cache-status error'; }
            });
    };

    // ── 静默后台检查更新（自动检查更新偏好设置开启时调用）────────────
    AppUpdate.silentCheckUpdate = function() {
        // 自动检查统一由 CXHotUpdate.checkForUpdates 管理，不再重复请求
        if (window.CXHotUpdate) return;
        // 同会话已弹过则跳过
        try { if (sessionStorage.getItem('cx_update_toast_shown')) return; } catch(e) {}

        var isCapacitor = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
        var isStandalone = (window.navigator.standalone === true) ||
                           (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);

        if (isCapacitor) {
            // Capacitor：走 Cloudflare 服务器（使用 raceFastest 共享镜像记忆）
            var CLOUDFLARE_SERVERS = (window.CX_SERVERS && window.CX_SERVERS.cloudflare) || [];
            if (!CLOUDFLARE_SERVERS.length) return;
            getCurrentApkVersion().then(function(currentVersion) {
                var ts = Date.now();
                var urls = CLOUDFLARE_SERVERS.map(function(url) {
                    return url.replace(/\/$/, '') + '/version.json?t=' + ts;
                });
                var doRace = (window.CX && window.CX.cxFetch)
                    ? window.CX.cxFetch(urls, {
                        fetchOptions: { cache: 'no-cache' },
                        timeout: 8000,
                        logPrefix: '[静默更新]',
                        group: 'cf',
                        persist: true,
                        validate: function(r) { return r && r.ok; },
                        transform: function(r) {
                            return r.json().then(function(data) {
                                if (!data || (data.version === undefined && data.apk_version === undefined)) throw new Error('invalid version.json');
                                return data;
                            });
                        }
                    }).then(function(result) {
                        var idx = result.idx;
                        return { serverUrl: CLOUDFLARE_SERVERS[idx], versionInfo: result.value };
                    })
                    : Promise.any(CLOUDFLARE_SERVERS.map(function(url) {
                        return fetch(url.replace(/\/$/, '') + '/version.json?t=' + ts, { cache: 'no-cache' })
                            .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
                            .then(function(d) { return { serverUrl: url, versionInfo: d }; });
                    })).catch(function() { return null; });

                doRace.then(function(result) {
                    if (!result) return;
                    var vi = result.versionInfo;

                    var latest = vi.apk_version || vi.version || '';
                    if (!latest) return;
                    var cmp = AppUpdate.compareVersion(latest.replace('v', ''), currentVersion.replace('v', ''));
                    if (cmp > 0) showUpdateToast(latest, 'capacitor');
                }).catch(function() {});
            }).catch(function() {});
        } else if (isStandalone) {
            // PWA standalone：走 version.json（使用 cxFetch 分层失败策略）
            var root = window.CX_ROOT || './';
            var currentPwa = '';
            try { currentPwa = localStorage.getItem('cx_pwa_version') || ''; } catch(e) {}
            var pwaUrl = root + 'version.json?t=' + Date.now();
            if (window.CX && window.CX.cxFetch) {
                window.CX.cxFetch([pwaUrl], {
                    fetchOptions: { cache: 'no-cache' },
                    timeout: 8000,
                    logPrefix: '[静默更新-PWA]'
                }).then(function(result) {
                    var v = result.value;
                    var latest = v.version || v.apk_version || '';
                    if (!latest) return;
                    var cmp = currentPwa
                        ? AppUpdate.compareVersion(latest, currentPwa)
                        : 1;
                    if (cmp > 0) showUpdateToast(latest, 'pwa');
                }).catch(function() {});
            } else {
                fetch(pwaUrl, { cache: 'no-cache' })
                    .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
                    .then(function(v) {
                        var latest = v.version || v.apk_version || '';
                        if (!latest) return;
                        var cmp = currentPwa
                            ? AppUpdate.compareVersion(latest, currentPwa)
                            : 1;
                        if (cmp > 0) showUpdateToast(latest, 'pwa');
                    }).catch(function() {});
            }
        }
    };

    // ── 更新 toast 横幅（顶部非阻塞提示）────────────────────────────
    function showUpdateToast(version, type) {
        try { if (sessionStorage.getItem('cx_update_toast_shown')) return; } catch(e) {}
        try { sessionStorage.setItem('cx_update_toast_shown', '1'); } catch(e) {}

        if (document.getElementById('cxUpdateToast')) return;

        var toast = document.createElement('div');
        toast.id = 'cxUpdateToast';
        toast.className = 'cx-update-toast';
        toast.innerHTML =
            '<span class="cx-update-toast-text">🆕 发现新版本 v' + version + '</span>' +
            '<button class="cx-update-toast-action" id="cxUpdateToastAction">查看详情</button>' +
            '<button class="cx-update-toast-close" id="cxUpdateToastClose" aria-label="关闭">×</button>';
        document.body.appendChild(toast);

        function dismiss() {
            toast.style.transition = 'opacity .3s, transform .3s';
            toast.style.opacity = '0';
            toast.style.transform = 'translateY(-100%)';
            setTimeout(function() { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 350);
        }

        document.getElementById('cxUpdateToastClose').addEventListener('click', dismiss);
        document.getElementById('cxUpdateToastAction').addEventListener('click', function() {
            dismiss();
            if (type === 'capacitor') {
                if (window.AppUpdate && window.AppUpdate.showCloudflareUpdateDialog) {
                    window.AppUpdate.showCloudflareUpdateDialog();
                }
            } else {
                var root = window.CX_ROOT || './';
                if (window.AppUpdate && window.AppUpdate.showPwaUpdateDialog) {
                    window.AppUpdate.showPwaUpdateDialog({ root: root });
                }
            }
        });

        // 5s 后自动消失
        setTimeout(dismiss, 5000);
    }

    // 初始化
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function() { AppUpdate.init(); });
    } else {
        AppUpdate.init();
    }

    // PWA standalone 的自动检查统一由 CXHotUpdate 调度

    // ==================== 开发版 APK（GitHub 直链 + 镜像，跳过正式站 CF 镜像） ====================
    function _devDownloadSources(url, mirrors) {
        var list = [];
        function add(u) { if (u && list.indexOf(u) === -1) list.push(u); }
        add(url);
        (mirrors || []).forEach(function(m) {
            var mm = String(m || '');
            if (!mm) return;
            if (!/\/$/.test(mm)) mm += '/';
            add(mm + url);
        });
        return list;
    }

    async function _devRankSources(sources) {
        var CapacitorHttp = getCapacitorHttp();
        if (!CapacitorHttp || sources.length <= 1) return sources.slice();
        var results = await Promise.all(sources.map(function(u, i) {
            var st = Date.now();
            return new Promise(function(resolve) {
                var timer = setTimeout(function() { resolve({ i: i, ok: false, ms: Infinity }); }, 5000);
                CapacitorHttp.get({ url: u, headers: { 'Range': 'bytes=0-102399' }, connectTimeout: 5000, readTimeout: 5000 })
                    .then(function(resp) { clearTimeout(timer); resolve({ i: i, ok: !!resp && (resp.status === 200 || resp.status === 206), ms: Date.now() - st }); })
                    .catch(function() { clearTimeout(timer); resolve({ i: i, ok: false, ms: Infinity }); });
            });
        }));
        var ok = results.filter(function(r) { return r.ok; }).sort(function(a, b) { return a.ms - b.ms; });
        var okSet = {};
        ok.forEach(function(r) { okSet[r.i] = true; });
        var ranked = ok.map(function(r) { return sources[r.i]; });
        sources.forEach(function(u, i) { if (!okSet[i]) ranked.push(u); });
        return ranked;
    }

    async function _devSha256Hex(blob) {
        var bytes;
        try {
            bytes = new Uint8Array(await blob.arrayBuffer());
        } catch (e) { return ''; }
        try {
            if (window.crypto && window.crypto.subtle && typeof window.crypto.subtle.digest === 'function') {
                var buf = await window.crypto.subtle.digest('SHA-256', bytes);
                var arr = new Uint8Array(buf), hex = '';
                for (var i = 0; i < arr.length; i++) { var h = arr[i].toString(16); hex += h.length === 1 ? '0' + h : h; }
                return hex;
            }
        } catch (e) {}
        try {
            if (window.CXHotUpdate && window.CXHotUpdate._internal && typeof window.CXHotUpdate._internal.sha256Hex === 'function') {
                return await window.CXHotUpdate._internal.sha256Hex(bytes);
            }
            if (window.CXHotUpdate && window.CXHotUpdate._internal && typeof window.CXHotUpdate._internal.sha256Pure === 'function') {
                return window.CXHotUpdate._internal.sha256Pure(bytes);
            }
        } catch (e) {}
        return '';
    }

    // 返回键、遮罩、取消按钮都由宿主对话框统一关闭。只允许取消到交给系统安装器之前。
    function openDevApkProgress() {
        var controller, cancelWait, cancelled = false, finished = false;
        var stop = new Promise(function(resolve) { cancelWait = resolve; });
        var dialog = window.CX.openDialog({
            id: 'devApkProgress',
            html: '<div class="cx-dialog" role="dialog" aria-label="下载开发版安装包" style="padding:20px;box-sizing:border-box;max-height:85vh;overflow-y:auto;text-align:center;">' +
                '<strong>下载开发版安装包</strong><p role="status">正在选择下载线路...</p>' +
                '<progress max="100" value="5" style="width:100%"></progress><div data-info></div>' +
                '<button type="button" style="margin-top:12px;min-height:44px;width:100%;color:inherit;background:transparent;border:1px solid currentColor;border-radius:8px;">取消下载</button></div>',
            onClose: function() {
                if (finished) return;
                cancelled = true;
                cancelWait();
                if (controller) controller.abort();
            }
        });
        if (!dialog) throw new Error('已有开发版安装包正在下载');
        dialog.mask.querySelector('button').addEventListener('click', function(e) {
            e.stopPropagation();
            if (!cancelled && !finished) dialog.close();
        });
        function checkCancelled() { if (cancelled) throw new Error('已取消下载'); }
        return {
            checkCancelled: checkCancelled,
            isCancelled: function() { return cancelled; },
            newRequest: function() {
                controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
                return { controller: controller };
            },
            // 原生测速等接口不支持中断，取消后忽略迟到的结果。
            wait: async function(task) {
                var value = await Promise.race([task, stop]);
                checkCancelled();
                return value;
            },
            update: function(message, pct, speed, bytes) {
                if (cancelled || finished) return;
                dialog.mask.querySelector('p').textContent = message;
                dialog.mask.querySelector('progress').value = pct;
                dialog.mask.querySelector('[data-info]').textContent = pct + '%' +
                    (bytes ? ' · ' + (bytes / 1048576).toFixed(2) + ' MB' : '') +
                    (speed ? ' · ' + Math.round(speed) + ' KB/s' : '');
            },
            finish: function() {
                if (cancelled || finished) return;
                finished = true;
                dialog.close();
            }
        };
    }

    AppUpdate.downloadDevApk = async function(meta, opts) {
        opts = opts || {};
        if (!meta || !opts.url) { alert('开发版安装包地址无效'); return { status: 'error', error: '开发版安装包地址无效' }; }
        var mirrors = opts.mirrors || ((window.CX_SERVERS && window.CX_SERVERS.githubMirrors) || []);
        if (!window.Capacitor || !window.Capacitor.Plugins) {
            var link = document.createElement('a');
            link.href = opts.url;
            link.download = meta.file || opts.url.split('/').pop();
            link.style.display = 'none';
            document.body.appendChild(link);
            link.click();
            setTimeout(function() { document.body.removeChild(link); }, 100);
            return { status: 'done' };
        }
        var Filesystem = window.Capacitor.Plugins.Filesystem;
        if (!Filesystem) { alert('Filesystem 插件未加载'); return { status: 'error', error: 'Filesystem 插件未加载' }; }
        var filename = meta.file || opts.url.split('/').pop();
        var saveAttempts = [
            { dir: 'EXTERNAL', path: 'Download/' + filename, name: 'Download 目录' },
            { dir: 'CACHE', path: 'downloads/' + filename, name: '缓存目录' },
            { dir: 'DATA', path: 'downloads/' + filename, name: '数据目录' }
        ];
        var progress;
        try {
            progress = openDevApkProgress();
            var sources = await progress.wait(_devRankSources(_devDownloadSources(opts.url, mirrors)));
            var blob = null, lastErr = null;
            for (var i = 0; i < sources.length; i++) {
                try {
                    progress.checkCancelled();
                    progress.update(i > 0 ? ('线路下载或校验失败，切换线路（' + (i + 1) + '/' + sources.length + '）...') : '正在下载开发版安装包...', 10, 0, 0);
                    var candBlob = await progress.wait(downloadFile(sources[i], progress.update, progress.newRequest()));
                    if (!candBlob) throw new Error('下载结果为空');
                    if (meta.size && candBlob.size !== meta.size) throw new Error('APK 大小不匹配: 已下载 ' + candBlob.size + ' 字节, 期望 ' + meta.size + ' 字节');
                    if (meta.sha256) {
                        var candSha = await progress.wait(_devSha256Hex(candBlob));
                        if (!candSha || candSha !== String(meta.sha256).toLowerCase()) throw new Error('APK 校验失败（sha256 不匹配）');
                    }
                    blob = candBlob;
                    lastErr = null;
                    break;
                } catch (e) {
                    progress.checkCancelled();
                    lastErr = e;
                    blob = null;
                    console.warn('[开发版APK下载] 线路失败:', sources[i], e && e.message ? e.message : e);
                }
            }
            if (!blob) throw (lastErr || new Error('所有下载线路都失败'));
            progress.update('下载完成，正在保存...', 80, 0, blob.size);
            var base64 = await progress.wait(blobToBase64(blob, function(pct) {
                progress.update('正在处理文件 (' + pct + '%)...', 80 + Math.round(pct * 0.1), 0, blob.size);
            }));
            progress.update('正在保存到本地...', 90, 0, blob.size);
            var fileUri = null, savedDir = null;
            for (var s = 0; s < saveAttempts.length; s++) {
                try {
                    progress.checkCancelled();
                    fileUri = await saveToFilesystem(saveAttempts[s].path, base64, saveAttempts[s].dir, progress.checkCancelled);
                    savedDir = saveAttempts[s].name;
                    break;
                } catch (e) {
                    progress.checkCancelled();
                    if (s === saveAttempts.length - 1) throw new Error('无法保存文件: ' + e.message);
                }
            }
            progress.checkCancelled();
            if (!fileUri) throw new Error('文件保存失败');
            progress.finish();
            var installed = false;
            var ApkInstaller = window.Capacitor.Plugins && window.Capacitor.Plugins.ApkInstaller;
            if (ApkInstaller) {
                try {
                    await ApkInstaller.install({ filePath: fileUri });
                    installed = true;
                } catch (e) { console.error('[APK安装] ApkInstaller 失败:', e); }
            }
            if (!installed) alert('无法自动打开安装器\n\n文件已下载到: ' + savedDir + '\n文件: ' + filename + '\n\n请手动到文件管理器安装');
            return { status: 'done' };
        } catch (error) {
            if (progress && progress.isCancelled()) return { status: 'cancelled' };
            console.error('[开发版APK下载] 失败:', error);
            var message = error && error.message ? error.message : '未知错误';
            alert('开发版安装包下载失败\n\n' + message);
            return { status: 'error', error: message };
        } finally {
            if (progress) progress.finish();
        }
    };

    window.AppUpdate = AppUpdate;
})();
