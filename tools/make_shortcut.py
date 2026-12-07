#!/usr/bin/env python3
"""Build a phone/watch Shortcut that sends answers to a `capture` job.

Usage:
  KIT_URL=https://<your-worker>.workers.dev CAPTURE_TOKEN=... python3 tools/make_shortcut.py build/unsigned.shortcut \
      --job journal \
      --choose mood=Great,Good,Fine,Low,Rough \
      --ask happened="What happened today?" \
      --ask grateful="One thing you are grateful for?" \
      --question

  --choose field=a,b,c   a menu of fixed answers
  --ask field=prompt     a dictated answer (the watch shows it as a menu: Answer or Skip)
  --question             also ask the job's rotating question of the day (sent as "answer")
  --inbox                also ask "Anything for your inbox?" (sent as "inbox")

Field names must match the job's options (sections[].field and fields[].field).
Then sign it on a Mac (Shortcuts only imports signed files):
  shortcuts sign --mode anyone --input build/unsigned.shortcut --output "build/Capture.shortcut"

The token is read from the environment and never printed. The built file contains it, so
keep the file private (build/ is in .gitignore).
"""
import argparse, os, plistlib, sys, uuid

OBJ = "\ufffc"  # placeholder character Shortcuts uses for an inline variable


def need(name):
    v = os.environ.get(name, "").strip()
    if not v:
        sys.exit(f"{name} is not set")
    return v


BASE = ""


def text(s):
    return {"Value": {"string": s, "attachmentsByRange": {}}, "WFSerializationType": "WFTextTokenString"}


def ref(uid, name):
    return {"Value": {"string": OBJ, "attachmentsByRange": {"{0, 1}": {"Type": "ActionOutput", "OutputUUID": uid, "OutputName": name}}},
            "WFSerializationType": "WFTextTokenString"}


def attach(uid, name):
    return {"Value": {"Type": "ActionOutput", "OutputUUID": uid, "OutputName": name}, "WFSerializationType": "WFTextTokenAttachment"}


def dict_field(pairs):
    return {"Value": {"WFDictionaryFieldValueItems": [{"WFItemType": 0, "WFKey": text(k), "WFValue": v} for k, v in pairs]},
            "WFSerializationType": "WFDictionaryFieldValue"}


def act(ident, **params):
    return {"WFWorkflowActionIdentifier": ident, "WFWorkflowActionParameters": params}


def uid():
    return str(uuid.uuid4()).upper()


def menu_answer(actions, title):
    """A menu with Answer (dictation) and Skip. Returns the menu end's id."""
    g, end_uid = uid(), uid()
    actions.append(act("is.workflow.actions.choosefrommenu", GroupingIdentifier=g, WFControlFlowMode=0,
                       WFMenuPrompt=title, WFMenuItems=["Answer", "Skip"]))
    actions.append(act("is.workflow.actions.choosefrommenu", GroupingIdentifier=g, WFControlFlowMode=1,
                       WFMenuItemTitle="Answer", WFMenuItemAttributedTitle=text("Answer")))
    actions.append(act("is.workflow.actions.dictatetext", UUID=uid(), WFSpeechLanguage="en-US"))
    actions.append(act("is.workflow.actions.choosefrommenu", GroupingIdentifier=g, WFControlFlowMode=1,
                       WFMenuItemTitle="Skip", WFMenuItemAttributedTitle=text("Skip")))
    actions.append(act("is.workflow.actions.gettext", UUID=uid(), WFTextActionText=text("skip")))
    actions.append(act("is.workflow.actions.choosefrommenu", GroupingIdentifier=g, WFControlFlowMode=2, UUID=end_uid))
    return end_uid


def build(token, job, chooses, asks, question, inbox):
    auth = [("Authorization", text("Bearer " + token))]
    actions, body = [], []
    for field, options in chooses:
        group, end = uid(), uid()
        actions.append(act("is.workflow.actions.choosefrommenu", GroupingIdentifier=group, WFControlFlowMode=0,
                           WFMenuPrompt=field.capitalize() + "?", WFMenuItems=options))
        for m in options:
            actions.append(act("is.workflow.actions.choosefrommenu", GroupingIdentifier=group, WFControlFlowMode=1,
                               WFMenuItemTitle=m, WFMenuItemAttributedTitle=text(m)))
            actions.append(act("is.workflow.actions.gettext", UUID=uid(), WFTextActionText=text(m)))
        actions.append(act("is.workflow.actions.choosefrommenu", GroupingIdentifier=group, WFControlFlowMode=2, UUID=end))
        body.append((field, ref(end, "Menu Result")))
    for field, prompt in asks:
        body.append((field, ref(menu_answer(actions, prompt), "Menu Result")))
    if question:
        q_url, q_val = uid(), uid()
        actions.append(act("is.workflow.actions.downloadurl", UUID=q_url, WFURL=f"{BASE}/{job}/question",
                           WFHTTPMethod="GET", ShowHeaders=True, WFHTTPHeaders=dict_field(auth)))
        actions.append(act("is.workflow.actions.getvalueforkey", UUID=q_val, WFDictionaryKey="question",
                           WFInput=attach(q_url, "Contents of URL")))
        body.append(("answer", ref(menu_answer(actions, ref(q_val, "Dictionary Value")), "Menu Result")))
        body.append(("question", ref(q_val, "Dictionary Value")))
    if inbox:
        body.append(("inbox", ref(menu_answer(actions, "Anything for your inbox?"), "Menu Result")))

    post = uid()
    actions.append(act("is.workflow.actions.downloadurl", UUID=post, WFURL=f"{BASE}/{job}", WFHTTPMethod="POST",
                       ShowHeaders=True, WFHTTPHeaders=dict_field(auth), WFHTTPBodyType="JSON", WFJSONValues=dict_field(body)))
    actions.append(act("is.workflow.actions.showresult", Text=ref(post, "Contents of URL")))

    return {
        "WFWorkflowActions": actions,
        "WFWorkflowClientVersion": "2607.0.2",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowMinimumClientVersionString": "900",
        "WFWorkflowIcon": {"WFWorkflowIconStartColor": 463140863, "WFWorkflowIconGlyphNumber": 59511},
        "WFWorkflowTypes": ["Watch"],
        "WFWorkflowImportQuestions": [],
        "WFWorkflowInputContentItemClasses": [],
        "WFWorkflowOutputContentItemClasses": [],
        "WFWorkflowHasShortcutInputVariables": False,
        "WFQuickActionSurfaces": [],
    }


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="Build a capture Shortcut")
    ap.add_argument("out")
    ap.add_argument("--job", required=True)
    ap.add_argument("--choose", action="append", default=[])
    ap.add_argument("--ask", action="append", default=[])
    ap.add_argument("--question", action="store_true")
    ap.add_argument("--inbox", action="store_true")
    a = ap.parse_args()
    chooses = [(c.split("=", 1)[0], c.split("=", 1)[1].split(",")) for c in a.choose]
    asks = [tuple(x.split("=", 1)) for x in a.ask]
    if not (chooses or asks or a.question or a.inbox):
        sys.exit("nothing to ask: add --choose, --ask, --question or --inbox")
    BASE = need("KIT_URL").rstrip("/")
    token = need("CAPTURE_TOKEN")
    os.makedirs(os.path.dirname(a.out) or ".", exist_ok=True)
    old = os.umask(0o077)
    with open(a.out, "wb") as f:
        plistlib.dump(build(token, a.job, chooses, asks, a.question, a.inbox), f, fmt=plistlib.FMT_BINARY)
    os.umask(old)
    print("built", a.out)
