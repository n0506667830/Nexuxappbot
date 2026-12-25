#!/usr/bin/env python3
"""Builds the Vercel site from the Claude artifact source (deal-room/app). Run after every app change:
   python3 build.py   -> writes index.html, copies jspdf/xlsx/inv next to it."""
import os, re, shutil, sys
HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(HERE, "..", "app")
src = open(os.path.join(APP, "index.html"), encoding="utf8").read()
n = src.count('const APP_URL="https://claude.ai/artifact/RHC9yr3cCDZnPz3RTV3yGA";')
if n != 1: sys.exit("APP_URL line not found")
src = src.replace('const APP_URL="https://claude.ai/artifact/RHC9yr3cCDZnPz3RTV3yGA";', 'const APP_URL=window.NEXSUS_APP_URL||"https://claude.ai/artifact/RHC9yr3cCDZnPz3RTV3yGA";')
m = re.search(r"<title>(.*?)</title>", src)
title = m.group(1) if m else "Nexsus Business World"
head = ('<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
        f'<title>{title}</title><meta name="robots" content="noindex">'
        '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="#1E2724"><meta name="apple-mobile-web-app-title" content="Nexus"><meta name="apple-mobile-web-app-capable" content="yes">'
        '<style>:root{color-scheme:light;box-sizing:border-box;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}html{scroll-padding-top:env(safe-area-inset-top,0px)}body{margin:0;padding:0;font:14px -apple-system,BlinkMacSystemFont,sans-serif;background:#fff;color:#000}img{max-width:100%}[hidden]:not([hidden=until-found i]){display:none!important}</style>'
        '<script src="/config.js"></script><script src="/vendor/supabase-2.119.2.js"></script><script src="/shim.js?v=106"></script>'
        '</head><body>\n')
src = re.sub(r"<title>.*?</title>\s*", "", src, count=1)
open(os.path.join(HERE, "index.html"), "w", encoding="utf8").write(head + src + "\n</body></html>\n")
for f in ["jspdf.umd.min.js", "xlsx.full.min.js"]:
    shutil.copy(os.path.join(APP, f), os.path.join(HERE, f))
for d in ["fonts"]:
    if os.path.isdir(os.path.join(HERE, d)): shutil.rmtree(os.path.join(HERE, d))
    shutil.copytree(os.path.join(APP, d), os.path.join(HERE, d))
if os.path.isdir(os.path.join(HERE, "inv")): shutil.rmtree(os.path.join(HERE, "inv"))
shutil.copytree(os.path.join(APP, "inv"), os.path.join(HERE, "inv"))
print("built index.html", len(head + src))
