#!/usr/bin/env python3
"""无影 SDK Demo 本地服务器（含 API 代理）"""

import http.server
import urllib.request
import urllib.error
import urllib.parse
import ssl
import sys
import os
import socket

# 创建不验证 SSL 证书的上下文（仅用于本地开发代理）
SSL_CTX = ssl.create_default_context()
SSL_CTX.check_hostname = False
SSL_CTX.verify_mode = ssl.CERT_NONE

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

# 代理路径映射（前缀不带尾部斜杠，方便匹配）
# 注意：/ecd-api 是地域化接口（如 DescribeDesktops、ApproveFotaUpdate），
# 实际 endpoint 会根据请求 body 中的 RegionId 动态构建，这里的值仅作为 fallback
PROXY_ROUTES = {
    '/api': 'https://appstream-center.cn-hangzhou.aliyuncs.com',
    '/ecd-api': 'https://ecd.cn-shanghai.aliyuncs.com',
}

# ECD 代理路由前缀（需要根据 RegionId 动态构建 endpoint）
ECD_PROXY_PREFIX = '/ecd-api'
# ECD 默认 RegionId（当请求体中未携带 RegionId 时使用）
ECD_DEFAULT_REGION_ID = 'cn-shanghai'

class DemoHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        # 设置根目录为 wuying-sdk-nodejs/
        super().__init__(*args, directory=os.path.dirname(os.path.abspath(__file__)), **kwargs)
    
    def do_POST(self):
        # 检查是否匹配代理路由
        for prefix, target in PROXY_ROUTES.items():
            if self.path.startswith(prefix):
                self._proxy_request(prefix, target)
                return
        self.send_error(404)
    
    def do_GET(self):
        for prefix, target in PROXY_ROUTES.items():
            if self.path.startswith(prefix):
                self._proxy_request(prefix, target)
                return
        super().do_GET()
    
    def do_OPTIONS(self):
        # 处理 CORS 预检请求
        for prefix in PROXY_ROUTES.keys():
            if self.path.startswith(prefix):
                self.send_response(200)
                self.send_header('Access-Control-Allow-Origin', '*')
                self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
                self.send_header('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization, x-acs-action, x-acs-version, x-acs-signature-nonce, x-acs-date, x-acs-content-sha256, x-acs-security-token, x-trace-id')
                self.end_headers()
                return
        super().do_OPTIONS()
    
    def _get_ecd_endpoint(self, body):
        """从请求体中提取 RegionId，构建动态 ECD endpoint

        ECD 接口（如 DescribeDesktops、ApproveFotaUpdate）是地域化的，必须根据
        请求中的 RegionId 路由到对应的 ecd.{regionId}.aliyuncs.com 域名。
        若解析失败或缺失 RegionId，则回退到默认地域。
        """
        region_id = ECD_DEFAULT_REGION_ID
        if body:
            try:
                params = urllib.parse.parse_qs(body.decode('utf-8'))
                if 'RegionId' in params and params['RegionId']:
                    region_id = params['RegionId'][0]
            except Exception:
                pass
        return f'https://ecd.{region_id}.aliyuncs.com'

    def _proxy_request(self, prefix, target_base):
        # 构建目标 URL：去掉代理前缀，剩余路径拼到目标地址
        remaining = self.path[len(prefix):]
        # 确保目标 URL 正确拼接（处理有无斜杠的情况）
        if remaining and not remaining.startswith('/'):
            remaining = '/' + remaining

        # 读取请求体
        content_length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(content_length) if content_length > 0 else None

        # ECD 接口需要根据请求体中的 RegionId 动态选择 endpoint
        if prefix == ECD_PROXY_PREFIX:
            target_base = self._get_ecd_endpoint(body)

        target_url = target_base + remaining

        # 构建请求
        req = urllib.request.Request(target_url, data=body, method=self.command)
        
        # 转发必要的请求头
        for header in ['Content-Type', 'Accept', 'Authorization', 'x-acs-action', 'x-acs-version', 'x-acs-signature-nonce', 'x-acs-date', 'x-acs-content-sha256', 'x-acs-security-token', 'x-trace-id']:
            value = self.headers.get(header)
            if value:
                req.add_header(header, value)
        
        try:
            with urllib.request.urlopen(req, context=SSL_CTX) as resp:
                self.send_response(resp.status)
                # 添加 CORS 响应头
                self.send_header('Access-Control-Allow-Origin', '*')
                # 返回响应头
                for key, value in resp.getheaders():
                    if key.lower() not in ('transfer-encoding', 'connection'):
                        self.send_header(key, value)
                self.end_headers()
                self.wfile.write(resp.read())
        except urllib.error.HTTPError as e:
            self.send_response(e.code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Access-Control-Allow-Origin', '*')
            self.end_headers()
            self.wfile.write(e.read())
        except Exception as e:
            self.send_response(502)
            self.send_header('Content-Type', 'text/plain')
            self.send_header('Access-Control-Allow-Origin', '*')
            self.end_headers()
            self.wfile.write(str(e).encode())
    
    def log_message(self, format, *args):
        # 简化日志输出
        print(f"  {args[0]}")

if __name__ == '__main__':
    print(f"\n✅ Demo 服务已启动 (端口 {PORT})")
    print(f"\n📄 Single Agent Demo: http://localhost:{PORT}/examples/single-agent-workflow.html")
    print(f"📄 Multi Agent Demo:  http://localhost:{PORT}/examples/multi-agent-workflow.html")
    print(f"\n按 Ctrl+C 停止\n")
    
    server = http.server.HTTPServer(('', PORT), DemoHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n服务已停止")
