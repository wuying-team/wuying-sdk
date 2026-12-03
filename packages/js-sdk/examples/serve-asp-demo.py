#!/usr/bin/env python3
"""无影 SDK - AspManager Demo 本地静态文件服务器"""

import http.server
import sys
import os
import socket


def find_available_port(start_port=3000, max_port=3010):
    """查找可用端口"""
    for port in range(start_port, max_port + 1):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(('', port))
                return port
            except OSError:
                continue
    raise RuntimeError(f"无法找到可用端口 ({start_port}-{max_port})")


PORT = int(sys.argv[1]) if len(sys.argv) > 1 else find_available_port()


class DemoHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        # 服务根目录为 wuying-sdk-nodejs/（examples/ 的上级目录）
        # 这样 asp-manager-demo.html 中 ../dist-browser/index.mjs 路径可正确解析
        super().__init__(*args, directory=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'), **kwargs)


if __name__ == '__main__':
    print(f"\n✅ AspManager Demo 静态文件服务已启动 (端口 {PORT})")
    print(f"\n📄 AspManager Demo:  http://localhost:{PORT}/examples/asp-manager-demo.html")
    print(f"\n按 Ctrl+C 停止\n")

    server = http.server.HTTPServer(('', PORT), DemoHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n服务已停止")
