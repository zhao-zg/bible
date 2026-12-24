package com.bible.reader;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        // 壳热更：冷启动守卫必须在 super.onCreate() 之前执行（此时 Bridge 尚未加载 WebView）
        ShellPlugin.prepareBoot(this);
        bridgeBuilder.setRouteProcessor(new ShellRouteProcessor(this));
        registerPlugin(ShellPlugin.class);

        // 重要：必须在 super.onCreate() 之前注册自定义插件
        registerPlugin(ApkInstallerPlugin.class);

        // 提前绑定 TTS 引擎，省去 2-3 秒初始化延迟
        TTSForegroundService.prewarmTts(this);
        super.onCreate(savedInstanceState);
    }
}
