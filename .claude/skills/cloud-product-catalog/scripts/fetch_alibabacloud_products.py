#!/usr/bin/env python3
"""抓取阿里云国际站产品列表页（https://www.alibabacloud.com/en/product），
输出 products-alibabacloud.json，字段结构与 products-aws.json / products-azure.json /
products-gcp.json 保持一致，供跨云产品映射使用。

属于 cloud-product-catalog skill 的阿里云抓取脚本。

页面结构要点（改动前先理解）：

1. 这个 URL 直接 curl 会被阿里云的反爬系统拦下，返回一个只有
   <punish-component /> 的 SPA 骨架页面，看不到任何真实数据。
   必须带完整的浏览器请求头（User-Agent、Accept、Accept-Language、
   Referer 等），并跟随 302 重定向到 `? _p_lc=1` 这个带参数的 URL
   （urllib 默认会跟）。拿到正常页面后，`<title>` 应该是
   "Alibaba Cloud Products and Cloud Computing Services"，如果不是说明
   被风控了，需要换 IP 或降低请求频率。

2. 2026-12 改版后页面不再是 data-data 配置 JSON，而是服务端渲染的
   HTML 结构，产品卡片直接写在 DOM 里：
     <section class="..._category">
       <h3 class="..._categoryTitle">Computing ...</h3>
       <section class="..._group">
         <h4 class="..._groupTitle">Cloud Server</h4>
         <a class="..._productCard" href="https://www.alibabacloud.com/product/ecs">
           <h5 class="..._productTitle">Elastic Compute Service (ECS)</h5>
           <p class="..._productDescription">...</p>
         </a>
       </section>
     </section>
   类名带构建时生成的哈希前缀（如 `_96383ce..._categoryTitle`），脚本只匹配
   下划线后的语义后缀，避免页面重新构建后哈希变化导致解析失败。
   Apsara Stack 分类下没有二级分组标题，产品直接挂在分类下，此时 categories
   只包含一级分类。

3. 同一产品经常挂在多个分类下，脚本按产品名合并，`categories` 存成数组——
   和 AWS/Azure/GCP 脚本的处理方式一致，避免映射时把同一产品当成多条记录。

只用 Python 标准库（urllib、re、html、json、gzip），不依赖第三方包。

用法：
    python .claude/skills/cloud-product-catalog/scripts/fetch_alibabacloud_products.py
    python .claude/skills/cloud-product-catalog/scripts/fetch_alibabacloud_products.py --output products-alibabacloud.json
"""

import argparse
import datetime
import gzip
import html as htmllib
import json
import re
import urllib.parse
import urllib.request

from diff_logger import write_json_with_diff

PAGE_URL = "https://www.alibabacloud.com/en/product"
BASE_URL = "https://www.alibabacloud.com/"
MODULE_TITLE = "Alibaba Cloud product catalog"
DEFAULT_OUTPUT_FILE = "products-alibabacloud.json"

# 完整模拟 Chrome 在 Windows 上的请求头，缺一些字段（特别是
# Accept-Language、Referer）会触发阿里云的风控 punish 页面。
# Accept-Encoding 只用 gzip/deflate，避免额外依赖 brotli。
REQUEST_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept": (
        "text/html,application/xhtml+xml,application/xml;q=0.9,"
        "image/avif,image/webp,image/apng,*/*;q=0.8"
    ),
    "Accept-Language": "en-US,en;q=0.9",
    "Accept-Encoding": "gzip, deflate",
    "Referer": "https://www.alibabacloud.com/",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "same-origin",
    "Upgrade-Insecure-Requests": "1",
}


def fetch_url(url: str) -> str:
    """下载指定 URL 的 HTML，处理 gzip / deflate 压缩。"""
    req = urllib.request.Request(url, headers=REQUEST_HEADERS)
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read()
        encoding = resp.headers.get("Content-Encoding", "").lower()
        if encoding == "gzip":
            raw = gzip.decompress(raw)
        elif encoding == "deflate":
            import zlib

            raw = zlib.decompress(raw)
        return raw.decode("utf-8")


def fetch_page_html() -> str:
    """下载产品列表页 HTML。"""
    return fetch_url(PAGE_URL)


def clean_text(fragment: str) -> str:
    """去掉 HTML 标签、反转义实体并压缩空白，得到纯文本。"""
    text = re.sub(r"<[^>]+>", " ", fragment or "")
    text = htmllib.unescape(text)
    return " ".join(text.split())


def normalize_url(url: str) -> str:
    """把 url 统一成绝对地址，去掉反爬跳转参数和 /en/ 前缀。"""
    if not url:
        return url
    parts = urllib.parse.urlsplit(url.strip())
    if not parts.scheme:
        url = BASE_URL + url.lstrip("/")
        parts = urllib.parse.urlsplit(url)
    path = parts.path.rstrip("/")
    path = re.sub(r"^/en/product/", "/product/", path)
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, path, "", ""))


def derive_id(url: str) -> str:
    """从 URL 推导产品 ID（仅辅助匹配用，阿里云没有官方内部 ID）。"""
    if not url:
        return None
    parts = urllib.parse.urlsplit(url)
    segments = [s for s in parts.path.split("/") if s]
    if "product" in segments:
        idx = segments.index("product")
        if idx + 1 < len(segments):
            return segments[idx + 1]
    if segments:
        return segments[0]
    host = parts.netloc.split(".")[0] if parts.netloc else ""
    return host or None


def parse_products(page_html: str):
    """解析服务端渲染的产品列表 HTML，按产品名合并多分类条目。"""
    merged = {}
    sections = re.split(r'(?=<section class="[^"]*_category">)', page_html)
    for section in sections:
        title_match = re.search(
            r'<h3 class="[^"]*_categoryTitle"[^>]*>(.*?)</h3>', section, re.S
        )
        if not title_match:
            continue
        first_level = clean_text(title_match.group(1)).rstrip("›").strip()

        # 按出现顺序排列分组标题和产品卡片，保证卡片归属最近的分组标题
        tokens = []
        for match in re.finditer(
            r'<h4 class="[^"]*_groupTitle"[^>]*>(.*?)</h4>', section, re.S
        ):
            tokens.append((match.start(), "group", clean_text(match.group(1))))
        for match in re.finditer(
            r'<a class="[^"]*_productCard"[^>]*href="([^"]+)"[^>]*>(.*?)</a>',
            section,
            re.S,
        ):
            inner = match.group(2)
            name_match = re.search(
                r'<h5 class="[^"]*_productTitle"[^>]*>(.*?)</h5>', inner, re.S
            )
            desc_match = re.search(
                r'<p class="[^"]*_productDescription"[^>]*>(.*?)</p>', inner, re.S
            )
            name = clean_text(name_match.group(1)) if name_match else ""
            desc = clean_text(desc_match.group(1)) if desc_match else ""
            tokens.append((match.start(), "card", (name, desc, match.group(1))))
        tokens.sort(key=lambda token: token[0])

        second_level = ""
        for _, kind, value in tokens:
            if kind == "group":
                second_level = value
                continue
            name, desc, link = value
            if not name:
                continue
            link = normalize_url(link)

            categories = [first_level] if first_level else []
            if second_level and second_level not in categories:
                categories.append(second_level)

            if name not in merged:
                merged[name] = {
                    "name": name,
                    "categories": categories,
                    "description": desc,
                    "link": link,
                    "id": derive_id(link),
                }
                continue

            entry = merged[name]
            for category in categories:
                if category and category not in entry["categories"]:
                    entry["categories"].append(category)
            if not entry["description"] and desc:
                entry["description"] = desc
            if not entry["link"] and link:
                entry["link"] = link
                entry["id"] = derive_id(link)

    return sorted(merged.values(), key=lambda x: x["name"].lower())


def scrape():
    page_html = fetch_page_html()
    if "_productCard" not in page_html:
        raise RuntimeError(
            "页面里没有找到产品卡片（class 含 _productCard），页面结构可能已变化"
            "（也可能是被风控返回了 punish 页面）"
        )
    return parse_products(page_html)


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output",
        default=DEFAULT_OUTPUT_FILE,
        help=f"输出文件路径（默认 {DEFAULT_OUTPUT_FILE}）",
    )
    return parser.parse_args()


def main():
    args = parse_args()

    products = scrape()

    output = {
        "source": PAGE_URL,
        "module": MODULE_TITLE,
        "fetchedAt": datetime.date.today().isoformat(),
        "totalProducts": len(products),
        "products": products,
    }

    write_json_with_diff(args.output, output, operation="阿里云产品目录抓取")

    print(f"共抓取 {len(products)} 个产品，已写入 {args.output}")


if __name__ == "__main__":
    main()
