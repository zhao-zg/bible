#!/usr/bin/env python3
"""
圣经阅读器构建脚本
从 zh_rcv.db 导出圣经数据，生成静态 PWA/APK 站点

3 阶段构建：
  1. 圣经数据准备（调用 export_bible_sql_json.py）
  2. 静态站点生成（复制资产 + 生成 manifest.json / sw.js）
  3. 版本与配置（version.json + remote-config.js）
"""

import base64
import json
import os
import shutil
import sys
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path

import yaml

# 项目根目录
ROOT_DIR = Path(__file__).resolve().parent


def main():
    """主构建入口 - 3 个阶段"""
    from scripts.check_tts import check_tts, check_tts_bundle
    check_tts()
    # 确保 stdout 使用 UTF-8
    if hasattr(sys.stdout, 'reconfigure'):
        try:
            sys.stdout.reconfigure(encoding='utf-8', errors='replace')
            sys.stderr.reconfigure(encoding='utf-8', errors='replace')
        except Exception:
            pass

    start_time = time.time()

    print("=" * 60)
    print(" 圣经阅读器构建脚本")
    print("=" * 60)
    print()

    # 加载配置
    config = load_config()
    print("✓ 配置文件加载成功")

    # 同步版本号到 package.json（Capacitor 从中读取 APK 版本）
    sync_version()

    # 读取 app_version（供 generate_sw 和 inject_app_version 使用）
    app_config_path = ROOT_DIR / 'app_config.json'
    app_version = '1.0.0'
    if app_config_path.exists():
        with open(app_config_path, 'r', encoding='utf-8') as f:
            app_config = json.load(f)
        app_version = app_config.get('version', '1.0.0')

    output_dir = ROOT_DIR / config.get('output_dir', 'output')

    # 清理旧的 output 目录，避免残留文件（如 zh-rcv/）
    if os.path.exists(output_dir):
        # Windows 上可能有进程锁定，使用 onexc 跳过无法删除的文件
        shutil.rmtree(output_dir, onexc=lambda *a: None)

    # 阶段 1：圣经数据准备
    print("\n📖 阶段 1：圣经数据准备...")
    prepare_bible_data(config, output_dir)

    # 阶段 2：静态站点生成
    print("\n🏗️  阶段 2：生成静态站点...")
    generate_static_site(config, output_dir, app_version)

    # 阶段 2.5：注入 APP_VERSION 到 index.html
    inject_app_version(output_dir, app_version)
    inject_hot_config(output_dir, app_version)

    # 阶段 2.6：多版本数据已直接保留在 bible/{lang}/ 目录中，无需 ZIP 打包
    # （APK/PWA 直接加载分片文件，无需远程下载）

    # 阶段 3：版本与配置
    print("\n📋 阶段 3：版本与配置...")
    generate_version_and_config(config, output_dir)

    # 阶段 4：统一热更（v3）：清理旧热更产物并生成 output/hot/
    build_hot_release_output(output_dir)
    check_tts_bundle(output_dir)

    elapsed = time.time() - start_time
    print(f"\n{'=' * 60}")
    print(f"✅ 构建完成！耗时 {elapsed:.1f} 秒")
    print(f"所有输出文件位于: {output_dir}/")
    print("=" * 60)


def load_config():
    """加载 config.yaml"""
    config_path = ROOT_DIR / 'config.yaml'
    with open(config_path, 'r', encoding='utf-8') as f:
        return yaml.safe_load(f)


def sync_version():
    """将 app_config.json 的版本号同步到 package.json，确保 Capacitor 打包时使用正确版本"""
    app_config_path = ROOT_DIR / 'app_config.json'
    pkg_path = ROOT_DIR / 'package.json'

    if not app_config_path.exists():
        print("⚠ app_config.json 不存在，跳过版本同步")
        return

    with open(app_config_path, 'r', encoding='utf-8') as f:
        app_config = json.load(f)
    app_version = app_config.get('version', '1.0.0')

    if not pkg_path.exists():
        print("⚠ package.json 不存在，跳过版本同步")
        return

    with open(pkg_path, 'r', encoding='utf-8') as f:
        pkg = json.load(f)

    old_version = pkg.get('version', '')
    if old_version == app_version:
        print(f"✓ 版本号已同步（v{app_version}）")
        return

    pkg['version'] = app_version
    with open(pkg_path, 'w', encoding='utf-8') as f:
        json.dump(pkg, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print(f"✓ 版本号已同步：{old_version} → {app_version}（package.json）")


# ──────────────────────── 阶段 1：圣经数据准备 ────────────────────────

def prepare_bible_data(config, output_dir):
    """调用 export_bible_sql_json.py 导出圣经数据到 output/data/"""
    db_path = ROOT_DIR / config.get('bible_db', 'resource/zh_rcv.db')
    data_dir = output_dir / 'data'
    data_dir.mkdir(parents=True, exist_ok=True)

    if not db_path.exists():
        print(f"✗ 圣经数据库不存在：{db_path}")
        sys.exit(1)

    # 将项目根目录加入 sys.path，以便导入 export_bible_sql_json
    root_str = str(ROOT_DIR)
    if root_str not in sys.path:
        sys.path.insert(0, root_str)

    from export_bible_sql_json import export_all

    print(f"  数据源：{db_path}")
    export_all(db_path, data_dir, normalize_xref=True)

    # 递归压缩 output/data/ 下所有 JSON（去缩进）减少打包体积
    compressed = 0
    saved_bytes = 0
    for dirpath, _dirnames, filenames in os.walk(data_dir):
        for filename in filenames:
            if not filename.endswith('.json'):
                continue
            filepath = Path(dirpath) / filename
            orig_size = filepath.stat().st_size
            try:
                with open(filepath, 'r', encoding='utf-8') as f:
                    data = json.load(f)
                with open(filepath, 'w', encoding='utf-8') as f:
                    json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
                new_size = filepath.stat().st_size
                saved_bytes += orig_size - new_size
                compressed += 1
            except Exception as e:
                print(f"  ⚠ 压缩失败 {filepath}: {e}")
    print(f"✓ JSON 压缩完成：{compressed} 个文件，节省 {saved_bytes / 1024 / 1024:.2f} MB")


# ──────────────────────── 阶段 2：静态站点生成 ────────────────────────

def generate_static_site(config, output_dir, app_version):
    """复制静态资产到 output/，生成 manifest.json 和 sw.js"""
    static_dir = ROOT_DIR / config.get('static_dir', 'src/static')
    template_dir = ROOT_DIR / 'src' / 'templates'

    # 1. 复制 index.html
    copy_index_html(static_dir, output_dir, config)

    # 2. 复制 CSS
    copy_css(static_dir, output_dir)

    # 3. 复制 JS（排除不需要的文件）
    copy_js(static_dir, output_dir)

    # 4. 复制 icons
    copy_icons(static_dir, output_dir)

    # 5. 复制 vendor
    copy_vendor(static_dir, output_dir)

    # 6. 复制静态 data 目录（book-names-i18n.json 等）
    copy_static_data(static_dir, output_dir)

    # 7. 复制圣经插图
    copy_images(static_dir, output_dir, config)

    # 8. 生成 manifest.json（替换名称）
    generate_manifest(template_dir, output_dir)

    # 9. 生成 sw.js（注入 APP_VERSION）
    generate_sw(template_dir, output_dir, app_version)

    # 10. 复制 _redirects
    copy_template_file(template_dir / '_redirects', output_dir / '_redirects')
    copy_template_file(template_dir / '_headers', output_dir / '_headers')

    # 11. 复制 changelog.json（如存在）
    changelog = ROOT_DIR / 'changelog.json'
    if changelog.exists():
        shutil.copy2(changelog, output_dir / 'changelog.json')
        print("✓ changelog.json 已复制")

    # 12. 创建 .nojekyll
    (output_dir / '.nojekyll').write_text('', encoding='utf-8')

    # 13. 生成顾念微工定时开放中间件（须在 copy_functions 之前）
    generate_sponsor_middleware(config)

    # 14. 复制 Cloudflare Pages Functions（服务端伪装拦截 + 顾念微工中间件）
    copy_functions(output_dir)


def copy_functions(output_dir):
    """复制项目根 functions/ 目录到 output/functions/（Cloudflare Pages 中间件）"""
    functions_src = ROOT_DIR / 'functions'
    if not functions_src.exists():
        return
    functions_dst = output_dir / 'functions'
    # 先清理，防残留旧文件
    if functions_dst.exists():
        shutil.rmtree(functions_dst, onexc=lambda *a: None)
    shutil.copytree(functions_src, functions_dst)
    files = [str(f.relative_to(functions_dst)) for f in functions_dst.rglob('*') if f.is_file()]
    if files:
        print(f"✓ functions 已复制（{len(files)} 个文件）")
    else:
        # 复制了空目录也没意义，删掉
        shutil.rmtree(functions_dst, onexc=lambda *a: None)


def copy_index_html(static_dir, output_dir, config=None):
    """复制 index.html 到 output/，并注入 web_access_mode 配置"""
    src = static_dir / 'index.html'
    if not src.exists():
        print(f"⚠ 未找到 {src}")
        return
    html = src.read_text(encoding='utf-8')
    # 注入网页入口访问策略（伪装维护页开关）
    mode = 'restricted'
    if config:
        m = config.get('web_access_mode')
        if m:
            mode = str(m).strip()
    anchor = '<!-- 伪装检测 -->'
    if anchor in html:
        inject = '<script>window.CX_WEB_ACCESS_MODE=' + json.dumps(mode) + ';</script>\n    ' + anchor
        html = html.replace(anchor, inject, 1)
    (output_dir / 'index.html').write_text(html, encoding='utf-8')
    print(f"✓ index.html 已复制（web_access_mode=\"{mode}\"）")


def copy_css(static_dir, output_dir):
    """复制 CSS 文件到 output/css/，可选 rcssmin 压缩"""
    css_src = static_dir / 'css'
    if not css_src.exists():
        return
    css_dst = output_dir / 'css'
    css_dst.mkdir(parents=True, exist_ok=True)

    try:
        import rcssmin
        has_cssmin = True
    except ImportError:
        has_cssmin = False

    file_count = 0
    saved_bytes = 0
    for f in css_src.iterdir():
        if not (f.is_file() and f.suffix == '.css'):
            continue
        orig_size = f.stat().st_size
        if has_cssmin:
            try:
                code = f.read_text(encoding='utf-8')
                minified = rcssmin.cssmin(code)
                (css_dst / f.name).write_text(minified, encoding='utf-8')
                new_size = len(minified.encode('utf-8'))
                saved_bytes += orig_size - new_size
            except Exception as e:
                print(f"  ⚠ CSS 压缩失败 {f.name}: {e}，回退到直接复制")
                shutil.copy2(f, css_dst / f.name)
        else:
            shutil.copy2(f, css_dst / f.name)
        file_count += 1

    if has_cssmin and file_count:
        print(f"✓ CSS 压缩完成：{file_count} 个文件，节省 {saved_bytes / 1024:.1f} KB")
    else:
        if not has_cssmin:
            print("⚠ rcssmin 未安装，CSS 未压缩（pip install rcssmin）")
        print(f"✓ CSS 文件已复制（{file_count} 个）")


def copy_js(static_dir, output_dir):
    """复制 JS 文件到 output/js/，可选 rjsmin 压缩（vendor/ 由 copy_vendor 处理）"""
    js_src = static_dir / 'js'
    if not js_src.exists():
        return
    js_dst = output_dir / 'js'
    js_dst.mkdir(parents=True, exist_ok=True)

    try:
        import rjsmin
        has_jsmin = True
    except ImportError:
        has_jsmin = False

    copied = 0
    saved_bytes = 0
    for f in sorted(js_src.rglob('*')):
        if not f.is_file():
            continue
        rel = f.relative_to(js_src)
        # vendor/ 由 copy_vendor 单独复制到根 vendor/，避免重复
        if rel.parts and rel.parts[0] == 'vendor':
            continue
        dst = js_dst / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        orig_size = f.stat().st_size
        # shared/sync 下的样式及已压缩的第三方库按原样复制。
        if has_jsmin and f.suffix == '.js' and not f.name.endswith('.min.js'):
            try:
                code = f.read_text(encoding='utf-8')
                minified = rjsmin.jsmin(code)
                dst.write_text(minified, encoding='utf-8')
                new_size = len(minified.encode('utf-8'))
                saved_bytes += orig_size - new_size
            except Exception as e:
                print(f"  ⚠ JS 压缩失败 {f.name}: {e}，回退到直接复制")
                shutil.copy2(f, dst)
        else:
            shutil.copy2(f, dst)
        copied += 1

    if has_jsmin and copied:
        print(f"✓ JS 压缩完成：{copied} 个文件，节省 {saved_bytes / 1024:.1f} KB")
    else:
        if not has_jsmin:
            print("⚠ rjsmin 未安装，JS 未压缩（pip install rjsmin）")
        print(f"✓ JS 文件已复制（{copied} 个）")


def copy_icons(static_dir, output_dir):
    """复制图标文件到 output/icons/，排除未使用的原图 icon.png"""
    icons_src = static_dir / 'icons'
    if not icons_src.exists():
        return
    icons_dst = output_dir / 'icons'
    icons_dst.mkdir(parents=True, exist_ok=True)
    # icon.png (2048x2048) 未在任何地方引用，排除以减小体积
    excluded = {'icon.png'}
    for f in icons_src.iterdir():
        if f.is_file() and f.name not in excluded:
            shutil.copy2(f, icons_dst / f.name)
    print("✓ 图标文件已复制")


def copy_vendor(static_dir, output_dir):
    """复制 vendor 目录（第三方库）到 output/vendor/"""
    vendor_src = static_dir / 'js' / 'vendor'
    if not vendor_src.exists():
        return
    vendor_dst = output_dir / 'vendor'
    vendor_dst.mkdir(parents=True, exist_ok=True)
    for f in vendor_src.iterdir():
        if f.is_file():
            shutil.copy2(f, vendor_dst / f.name)
    print("✓ vendor 目录已复制")


def copy_images(static_dir, output_dir, config=None):
    """复制并转换 9 张圣经插图到 output/img/（PNG → WebP）

    转换策略：
    - 所有图片统一转为 WebP 格式（quality=82，视觉无损，体积缩小约 40-60%）
    - 大于 500KB 的源图：若宽或高超过 1200px 则缩小 50%
    - Pillow 不可用时回退为直接复制 PNG（不转换）
    """
    img_src = static_dir / 'img'
    if not img_src.exists():
        return

    required_images = [
        '18.png', 'NW.png', 'br.png', 'EO.png', 'kE.png',
        'KR.png', 'Mr.png', 'O9.png', 'XJ.png'
    ]
    img_dst = output_dir / 'img'
    img_dst.mkdir(parents=True, exist_ok=True)

    # 尝试加载 Pillow
    try:
        from PIL import Image
        has_pillow = True
    except ImportError:
        has_pillow = False
        print("⚠ Pillow 未安装，插图不压缩（pip install Pillow）")

    copied = 0
    for filename in required_images:
        src_file = img_src / filename
        if not src_file.exists():
            print(f"⚠ 未找到圣经插图：{filename}")
            continue

        # 输出文件名：.png → .webp
        webp_name = Path(filename).stem + '.webp'
        dst_file = img_dst / webp_name
        orig_size = src_file.stat().st_size

        if not has_pillow:
            # 无 Pillow：直接复制原 PNG，不改扩展名
            dst_file = img_dst / filename
            shutil.copy2(src_file, dst_file)
        else:
            img = Image.open(src_file)
            # 大于 500KB 且尺寸过大时先缩小
            if orig_size > 500 * 1024:
                w, h = img.size
                if w > 1200 or h > 1200:
                    img = img.resize((w // 2, h // 2), Image.LANCZOS)
            img.save(dst_file, 'WEBP', quality=82, method=6)

        new_size = dst_file.stat().st_size
        saved = (1 - new_size / orig_size) * 100 if orig_size else 0
        print(f"  {filename} → {webp_name if has_pillow else filename}: "
              f"{orig_size//1024}KB → {new_size//1024}KB ({saved:.0f}% saved)")
        copied += 1

    print(f"✓ 圣经插图已处理（{copied}/{len(required_images)}）")

    # 复制顾念微工二维码图片到 output/img/zanzhu/（按 config sponsor_images 白名单，
    # 不进 APK、不缓存，仅部署到服务器供远程加载；sponsor_enabled=false 时不发布）
    sponsor_cfg = get_sponsor_config(config) if config else None
    if sponsor_cfg and sponsor_cfg['enabled']:
        zanzhu_dst = output_dir / 'img' / 'zanzhu'
        zanzhu_dst.mkdir(parents=True, exist_ok=True)
        zanzhu_count = 0
        for url in (sponsor_cfg['images'] or {}).values():
            if not url:
                continue
            name = str(url).rsplit('/', 1)[-1]
            src = img_src / 'zanzhu' / name
            if src.is_file():
                shutil.copy2(src, zanzhu_dst / name)
                zanzhu_count += 1
            else:
                print(f"⚠ 未找到顾念微工二维码图片: {src}")
        if zanzhu_count:
            print(f"✓ 顾念微工二维码已复制（{zanzhu_count} 张，远程加载、不缓存）")


def copy_static_data(static_dir, output_dir):
    """复制 src/static/data/ 中的静态数据文件（如 book-names-i18n.json）到 output/data/，并压缩"""
    data_src = static_dir / 'data'
    if not data_src.exists():
        return
    data_dst = output_dir / 'data'
    data_dst.mkdir(parents=True, exist_ok=True)
    copied = 0
    for f in data_src.iterdir():
        if f.is_file() and f.suffix == '.json':
            # 复制并压缩
            with open(f, 'r', encoding='utf-8') as fh:
                data = json.load(fh)
            with open(data_dst / f.name, 'w', encoding='utf-8') as fh:
                json.dump(data, fh, ensure_ascii=False, separators=(',', ':'))
            copied += 1
    if copied:
        print(f"✓ 静态数据文件已复制并压缩（{copied} 个）")


def generate_manifest(template_dir, output_dir):
    """从模板生成 manifest.json，替换名称为圣经"""
    manifest_src = template_dir / 'main_manifest.json'
    if not manifest_src.exists():
        print("⚠ manifest 模板不存在")
        return

    with open(manifest_src, 'r', encoding='utf-8-sig') as f:
        manifest = json.load(f)

    # 替换为圣经项目信息
    manifest['name'] = '圣经'
    manifest['short_name'] = '圣经'
    manifest['description'] = '多语言圣经阅读 - 含注解和串珠'

    out_path = output_dir / 'manifest.json'
    with open(out_path, 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    print("✓ manifest.json 已生成")


def generate_sw(template_dir, output_dir, app_version):
    """从模板生成 sw.js，注入 APP_VERSION 到注释中触发 SW 更新"""
    sw_src = template_dir / 'main_sw.js'
    if not sw_src.exists():
        print("⚠ sw.js 模板不存在")
        return
    # 读取模板并替换 {{APP_VERSION}} 为应用版本号
    content = sw_src.read_text(encoding='utf-8')
    content = content.replace('{{APP_VERSION}}', app_version)
    out_path = output_dir / 'sw.js'
    out_path.write_text(content, encoding='utf-8')
    print(f"✓ sw.js 已生成（版本 {app_version}）")


def inject_app_version(output_dir, app_version):
    """将 APP_VERSION 注入到 output/index.html 的 CX_APP_VERSION_INJECT 占位符"""
    index_path = output_dir / 'index.html'
    if not index_path.exists():
        return
    with open(index_path, 'r', encoding='utf-8') as f:
        html = f.read()
    placeholder = '/* CX_APP_VERSION_INJECT */'
    if placeholder not in html:
        print('⚠ index.html 中未找到 CX_APP_VERSION_INJECT 占位符，跳过注入')
        return
    inject_script = "window.CX_APP_VERSION = '%s';" % app_version
    html = html.replace(placeholder, inject_script)
    with open(index_path, 'w', encoding='utf-8') as f:
        f.write(html)
    print('✓ CX_APP_VERSION=%s 已注入 index.html' % app_version)


def inject_hot_config(output_dir, app_version):
    """将统一热更配置注入到 output/index.html 的 CX_HOT_INJECT 占位符"""
    index_path = os.path.join(output_dir, 'index.html')
    if not os.path.exists(index_path):
        return
    with open(index_path, 'r', encoding='utf-8') as f:
        html = f.read()
    placeholder = '/* CX_HOT_INJECT */'
    if placeholder not in html:
        print('⚠ index.html 中未找到 CX_HOT_INJECT 占位符，跳过注入')
        return
    parts = str(app_version).split('.')
    base_line = '.'.join(parts[:2]) if len(parts) >= 2 else str(app_version)
    cfg = {
        'app': 'bible',
        'version': str(app_version),
        'baseLine': base_line,
        'autoCheckDefault': False,
        'releasePath': 'hot/release.json',
    }
    inject_script = 'window.__CX_HOT__ = %s;' % json.dumps(cfg, ensure_ascii=False)
    html = html.replace(placeholder, inject_script)
    with open(index_path, 'w', encoding='utf-8') as f:
        f.write(html)
    print('✓ 统一热更配置已注入 index.html')


def build_hot_release_output(output_dir):
    """统一热更（v3）：清理旧热更产物并生成 output/hot/。"""
    from scripts.build_hot_release import build_hot_release, cleanup_legacy_output
    removed = cleanup_legacy_output(str(ROOT_DIR), str(output_dir))
    if removed:
        print('✓ 已清理旧热更产物: %s' % ', '.join(removed))
    result = build_hot_release(str(ROOT_DIR), 'bible', str(output_dir))
    print('✓ 热更清单已生成: %s files=%d total=%.2fMB' % (
        result['version'], result['fileCount'], result['totalSize'] / (1024 * 1024)))


def copy_template_file(src, dst):
    """复制模板文件（如 _redirects）"""
    if src.exists():
        shutil.copy2(src, dst)
        print(f"✓ {src.name} 已复制")


# ──────────────────────── 阶段 3：版本与配置 ────────────────────────

# 顾念微工：配置归一化 / 中间件生成的通用实现在项目根目录 sponsor_schedule.py（三端共用同一份源码）
from sponsor_schedule import (
    build_middleware_js,
    normalize_sponsor_schedule as _normalize_sponsor_schedule,
    sponsor_images_from_config,
    sync_middleware,
)


def normalize_sponsor_schedule(config):
    """归一化 sponsor_schedule（通用实现见 sponsor_schedule.py，三端同一份）"""
    raw = config.get('sponsor_schedule') if isinstance(config, dict) else None
    return _normalize_sponsor_schedule(raw)


DEFAULT_USAGE_STATS_ENDPOINT = 'https://usage.1189.dpdns.org/v1/report'
DEFAULT_USAGE_STATS_ENDPOINTS = [
    DEFAULT_USAGE_STATS_ENDPOINT,
    'https://usage.zhaozg.dpdns.org/v1/report',
]
MAX_USAGE_STATS_ENDPOINTS = 8


def _normalize_usage_stats_endpoint(value):
    """校验单个上报地址；非法时返回空字符串。"""
    if not isinstance(value, str):
        return ''
    endpoint = value.strip()
    if (not endpoint or len(endpoint) > 500
            or not (endpoint.startswith('http://') or endpoint.startswith('https://'))
            or any(ch.isspace() for ch in endpoint)):
        return ''
    return endpoint


def normalize_usage_stats_config(config):
    """归一化 config.yaml 的 usage_stats（snake_case 构建配置）。"""
    raw = (config or {}).get('usage_stats') or {}
    if not isinstance(raw, dict):
        raw = {}
    enabled_raw = raw.get('enabled', False)
    if isinstance(enabled_raw, str):
        enabled = enabled_raw.strip().lower() in ('1', 'true', 'yes', 'on')
    else:
        enabled = bool(enabled_raw)

    endpoints = []

    def add_endpoint(value):
        endpoint_value = _normalize_usage_stats_endpoint(value)
        if (endpoint_value and len(endpoints) < MAX_USAGE_STATS_ENDPOINTS
                and endpoint_value not in endpoints):
            endpoints.append(endpoint_value)

    raw_endpoint = raw.get('endpoint')
    if isinstance(raw_endpoint, (list, tuple)):
        for item in raw_endpoint:
            add_endpoint(item)
        raw_endpoint = raw_endpoint[0] if raw_endpoint else None
    raw_endpoints = raw.get('endpoints')
    if isinstance(raw_endpoints, (list, tuple)):
        for item in raw_endpoints:
            add_endpoint(item)
    elif raw_endpoints is not None:
        add_endpoint(raw_endpoints)

    endpoint = _normalize_usage_stats_endpoint(raw_endpoint)
    if not endpoint and endpoints:
        endpoint = endpoints[0]
    if not endpoint:
        endpoint = DEFAULT_USAGE_STATS_ENDPOINT
    if not endpoints:
        endpoints = list(DEFAULT_USAGE_STATS_ENDPOINTS)
    if endpoint not in endpoints:
        endpoints.insert(0, endpoint)
        endpoints = endpoints[:MAX_USAGE_STATS_ENDPOINTS]
    try:
        interval_days = int(raw.get('interval_days', 1))
    except (TypeError, ValueError):
        interval_days = 1
    interval_days = max(1, min(30, interval_days))
    try:
        timezone_offset = int(raw.get('timezone_offset', 8))
    except (TypeError, ValueError):
        timezone_offset = 8
    timezone_offset = max(-12, min(14, timezone_offset))
    return {
        'enabled': enabled,
        'endpoint': endpoint,
        'endpoints': endpoints,
        'interval_days': interval_days,
        'timezone_offset': timezone_offset,
    }


def usage_stats_remote_config(usage_cfg):
    """把归一化配置转成 remote-config.js 使用的 camelCase 结构。"""
    return {
        'enabled': bool(usage_cfg.get('enabled', False)),
        'endpoint': usage_cfg.get('endpoint', DEFAULT_USAGE_STATS_ENDPOINT),
        'endpoints': list(usage_cfg.get('endpoints') or DEFAULT_USAGE_STATS_ENDPOINTS),
        'intervalDays': usage_cfg.get('interval_days', 1),
        'timezoneOffset': usage_cfg.get('timezone_offset', 8),
    }



def get_sponsor_config(config):
    """汇总顾念微工配置（enabled / 显示时长 / 链接 / 二维码 / 定时开放）"""
    images = config.get('sponsor_images')
    images = images if isinstance(images, dict) else {}
    links = []
    for item in (config.get('sponsor_links') or []):
        if isinstance(item, dict) and item.get('text') and item.get('url'):
            links.append({'text': str(item['text']), 'url': str(item['url'])})
    try:
        show_minutes = int(config.get('sponsor_show_minutes', 30) or 30)
    except (TypeError, ValueError):
        show_minutes = 30
    return {
        'enabled': bool(config.get('sponsor_enabled', False)),
        'show_minutes': max(0, show_minutes),
        'images': {'wx': str(images.get('wx') or ''), 'zfb': str(images.get('zfb') or '')},
        'links': links,
        'schedule': normalize_sponsor_schedule(config),
    }


def generate_sponsor_middleware(config):
    """按 sponsor_schedule 生成 Cloudflare Pages 中间件，仅控制顾念微工二维码的定时开放。

    生成 functions/_middleware.js（随后 copy_functions() 复制到 output/functions/）。
    站点其它路径不受影响，网页伪装拦截仍由 functions/[[path]].js 负责。
    """
    return sync_middleware(
        normalize_sponsor_schedule(config),
        [str(ROOT_DIR / 'functions' / '_middleware.js')],
        image_prefix='/img/zanzhu/',
        image_names=sponsor_images_from_config(config),
        sponsor_enabled=bool(config.get('sponsor_enabled', False)),
    )


def generate_version_and_config(config, output_dir):
    """生成 version.json、remote-config.js，复制 app_config.json"""

    # 1. 读取 app_config.json 获取版本号
    app_config_path = ROOT_DIR / 'app_config.json'
    app_version = '1.0.0'
    if app_config_path.exists():
        with open(app_config_path, 'r', encoding='utf-8') as f:
            app_config = json.load(f)
        app_version = app_config.get('version', '1.0.0')

    # 2. 生成 version.json
    tz_cn = timezone(timedelta(hours=8))
    now = datetime.now(tz_cn)

    # 顾念微工配置写入 version.json（检查更新时以它为准，可覆盖 remote-config.js 中的同名配置）
    sponsor_cfg = get_sponsor_config(config)
    usage_stats_cfg = normalize_usage_stats_config(config)
    version_info = {
        'version': app_version,
        'build_time': now.strftime('%Y-%m-%dT%H:%M:%S+08:00'),
        'apk_version': app_version,
        'apk_file': f'bible-v{app_version}.apk',
        'sponsor_enabled': sponsor_cfg['enabled'],
        'sponsor_schedule': sponsor_cfg['schedule'],
        'usage_stats': usage_stats_cfg,
        # 兼容旧版本客户端：旧包只认 legacy sponsor 字段
        'sponsor': {
            'enable': sponsor_cfg['enabled'],
            'wx_qr': (sponsor_cfg['images'] or {}).get('wx', ''),
            'zfb_qr': (sponsor_cfg['images'] or {}).get('zfb', ''),
        },
    }
    version_path = output_dir / 'version.json'
    with open(version_path, 'w', encoding='utf-8') as f:
        json.dump(version_info, f, ensure_ascii=False, indent=2)
    print(f"✓ version.json 已生成（v{app_version}）")

    # 3. 生成测速文件（大小由 config speedtest_size 控制，供客户端线路测速）
    speedtest_kb = config.get('speedtest_size', 300)
    speedtest_bytes = speedtest_kb * 1024
    speedtest_path = output_dir / 'speedtest.bin'
    speedtest_path.write_bytes(b'\0' * speedtest_bytes)
    print(f"✓ speedtest.bin 已生成（{speedtest_kb}KB，竞速测速专用）")

    # 4. 生成 remote-config.js（如果有远程服务器配置）
    remote_servers = config.get('remote_servers', {})
    if remote_servers:
        speedtest_cfg = {
            'size': speedtest_bytes,
            'timeout_per_100kb': config.get('speedtest_timeout_per_100kb', 2),
            'fast_threshold': config.get('speedtest_fast_threshold', 500),
        }
        generate_remote_config_js(remote_servers, output_dir, speedtest_cfg, sponsor_cfg,
                                  usage_stats_cfg)

    # 测速配置清理（不写入 version_info）
    version_info.pop('speedtest_size', None)
    version_info.pop('speedtest_timeout_per_100kb', None)
    version_info.pop('speedtest_fast_threshold', None)

    # 5. 复制 app_config.json 到 output/
    if app_config_path.exists():
        shutil.copy2(app_config_path, output_dir / 'app_config.json')
        print("✓ app_config.json 已复制")


def obfuscate_address_config(path):
    """CI 环境混淆地址集合文件（remote-config.js）：RC4 字符串数组 + 控制流 + 自保护（与 cx/books 同级）。"""
    try:
        path = str(path)
        if not os.path.isfile(path):
            return False
        _env = os.environ.get('OBFUSCATE_JS', '').strip().lower()
        if _env in ('0', 'false', 'no'):
            return False
        if not (_env in ('1', 'true', 'yes') or os.environ.get('CI') or os.environ.get('GITHUB_ACTIONS')):
            return False
        import subprocess
        exe = shutil.which('javascript-obfuscator')
        if not exe:
            print('⚠ 未安装 javascript-obfuscator（CI 需 npm install -g javascript-obfuscator），跳过地址配置混淆')
            return False
        tmp = path + '.obf.tmp.js'
        cmd = [
            exe, path, '--output', tmp,
            '--compact', 'true',
            '--string-array', 'true',
            '--string-array-encoding', 'rc4',
            '--string-array-threshold', '1',
            '--string-array-wrappers-count', '3',
            '--string-array-wrappers-chained-calls', 'true',
            '--string-array-calls-transform', 'true',
            '--control-flow-flattening', 'true',
            '--dead-code-injection', 'true',
            '--identifier-names-generator', 'hexadecimal',
            '--identifiers-prefix', '_0x',
            '--self-defending', 'true',
            '--simplify', 'true',
            '--seed', '20241225',
        ]
        res = subprocess.run(cmd, capture_output=True, text=True)
        if res.returncode == 0 and os.path.isfile(tmp) and os.path.getsize(tmp) > 0:
            os.replace(tmp, path)
            print(f'🔐 已混淆地址配置: {os.path.basename(path)}')
            return True
        print(f'⚠ 地址配置混淆失败: {(res.stderr or "")[:200]}')
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except Exception:
            pass
    except Exception as e:
        print(f'⚠ 地址配置混淆异常: {e}')
    return False


def dev_channel_remote_cfg_b64(remote_servers):
    """生成开发版通道地址配置 BASE64(JSON)（与地址集合同走 remote-config base64 通道）。"""
    try:
        _root = os.path.dirname(os.path.abspath(__file__))
        if _root not in sys.path:
            sys.path.insert(0, _root)
        from scripts.dev_channel import dev_channel_config_enc
        return dev_channel_config_enc('bible', (remote_servers or {}).get('github_mirrors', []))
    except Exception as e:
        print(f"⚠ 开发版通道配置生成失败（已跳过）: {e}")
        return ''


def generate_remote_config_js(remote_servers, output_dir, speedtest_cfg=None, sponsor_cfg=None,
                              usage_stats_cfg=None):
    """从配置生成 remote-config.js（URL 以 base64 存储，运行时 atob() 解码）"""
    def b64(s):
        return base64.b64encode(s.encode()).decode()

    def arr(urls):
        if not urls:
            return '[]'
        return '[' + ','.join(f"_d('{b64(u)}')" for u in urls) + ']'

    cf = remote_servers.get('cloudflare', [])
    gh_api = remote_servers.get('github_api', '')
    mirrors = remote_servers.get('github_mirrors', [])
    push = remote_servers.get('push', [])
    ip_apis = remote_servers.get('ip_apis', [])
    dev_cfg = dev_channel_remote_cfg_b64(remote_servers)

    # 测速配置
    st_parts = []
    if speedtest_cfg:
        st_parts.append(f"size:{speedtest_cfg['size']}")
        st_parts.append(f"timeoutPer100kb:{speedtest_cfg['timeout_per_100kb']}")
        st_parts.append(f"fastThreshold:{speedtest_cfg['fast_threshold']}")
    st_js = 'speedtest:{' + ','.join(st_parts) + '}' if st_parts else ''

    # 顾念微工配置（enabled / 入口显示时长 / 快捷链接 / 二维码 / 定时开放）
    sponsor_js = ''
    if sponsor_cfg:
        imgs = sponsor_cfg.get('images') or {}
        img_parts = [
            "{0}:_d('{1}')".format(key, b64(imgs.get(key) or ''))
            for key in ('wx', 'zfb') if imgs.get(key)
        ]
        link_parts = [
            "{{text:_d('{0}'),url:_d('{1}')}}".format(b64(link['text']), b64(link['url']))
            for link in (sponsor_cfg.get('links') or [])
        ]
        sched_js = json.dumps(sponsor_cfg.get('schedule') or {}, ensure_ascii=False, separators=(',', ':'))
        sponsor_js = (
            ',sponsorEnabled:' + ('true' if sponsor_cfg.get('enabled') else 'false')
            + ',sponsorShowMinutes:' + str(int(sponsor_cfg.get('show_minutes') or 30))
            + ',sponsorImages:{' + ','.join(img_parts) + '}'
            + ',sponsorLinks:[' + ','.join(link_parts) + ']'
            + ',sponsorSchedule:' + sched_js
        )

    usage_js = ''
    if usage_stats_cfg is not None:
        usage_js = ',usageStats:' + json.dumps(
            usage_stats_remote_config(usage_stats_cfg),
            ensure_ascii=False, separators=(',', ':'))

    js = (
        "(function(){"
        "function _d(s){try{var b=atob(s),u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);return new TextDecoder('utf-8').decode(u);}catch(e){return '';}}"
        "window.CX_SERVERS={"
        f"cloudflare:{arr(cf)},"
        f"githubApi:_d('{b64(gh_api)}'),"
        f"githubMirrors:{arr(mirrors)},"
        f"push:{arr(push)},"
        f"ipApis:{arr(ip_apis)}"
        + (',' + st_js if st_js else '')
        + sponsor_js
        + usage_js
        + (f",devCfg:'{dev_cfg}'" if dev_cfg else '')
        + "};})();"
    )

    js_dir = output_dir / 'js'
    js_dir.mkdir(parents=True, exist_ok=True)
    out_path = js_dir / 'remote-config.js'
    with open(out_path, 'w', encoding='utf-8') as f:
        f.write(js)
    print(f"✓ remote-config.js 已生成")
    # 地址集合文件在 CI 中混淆（随后 build_hot_release 会按混淆后的文件计算清单哈希）
    obfuscate_address_config(out_path)


if __name__ == '__main__':
    main()
