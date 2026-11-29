#!/usr/bin/env python3
"""Create a GitHub repo (parameterized) using the same surrogate credential
flow as ~/workspace/makefun/github_put.py. Never prints the credential.

Usage: create_repo.py <owner> <repo-name> <description> <public|private>
"""
import json
import sys
import urllib.request

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

CONN = "custom.github"
HOSTS = ["api.github.com"]
BASE = "https://api.github.com"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused, verify the endpoint")


def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("Content-Type", "application/json")
    add_surrogate_to_request(req, CONN, allowed_hosts=HOSTS)
    try:
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=60) as resp:
            return resp.status, read_json_response(resp), dict(resp.headers)
    except urllib.error.HTTPError as e:
        try:
            payload = json.loads(e.read().decode())
        except Exception:
            payload = {"message": "unreadable error body"}
        return e.code, payload, dict(e.headers)


def main():
    owner, name, description, visibility = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
    s0, b0, _ = call("GET", f"/repos/{owner}/{name}")
    if s0 == 200:
        print(json.dumps({"status": 200, "repo": f"{owner}/{name}", "exists": True,
                          "html_url": b0.get("html_url"), "private": b0.get("private"),
                          "default_branch": b0.get("default_branch")}))
        return
    status, body, _ = call("POST", "/user/repos", {
        "name": name,
        "description": description,
        "private": visibility == "private",
        "has_issues": True,
        "has_projects": False,
        "has_wiki": False,
        "auto_init": False,
    })
    print(json.dumps({"status": status, "repo": f"{owner}/{name}",
                      "html_url": body.get("html_url"), "message": body.get("message"),
                      "full_name": body.get("full_name")}))


if __name__ == "__main__":
    main()
