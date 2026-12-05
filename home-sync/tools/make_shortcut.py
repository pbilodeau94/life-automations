#!/usr/bin/env python3
"""Build the "Evening interview" Shortcut (unsigned plist) for your worker.

Usage:
  WORKER_URL=https://home-sync.<your-subdomain>.workers.dev \
  INTERVIEW_TOKEN=... python3 tools/make_shortcut.py "build/unsigned.shortcut"

Then sign it on a Mac (Shortcuts only imports signed files):
  shortcuts sign --mode anyone --input build/unsigned.shortcut --output "build/Evening interview.shortcut"
  open "build/Evening interview.shortcut"

The token is read from the environment and never printed. The built file contains
the token, so keep it private and do not commit it (build/ is in .gitignore).
"""
import os, plistlib, sys, uuid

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


def build(token):
    auth = [("Authorization", text("Bearer " + token))]
    actions = []

    q_url, q_val = uid(), uid()
    actions.append(act("is.workflow.actions.downloadurl", UUID=q_url, WFURL=BASE + "/interview/question",
                       WFHTTPMethod="GET", ShowHeaders=True, WFHTTPHeaders=dict_field(auth)))
    actions.append(act("is.workflow.actions.getvalueforkey", UUID=q_val, WFDictionaryKey="question",
                       WFInput=attach(q_url, "Contents of URL")))

    group, menu_end = uid(), uid()
    moods = ["Great", "Good", "Fine", "Low", "Rough"]
    actions.append(act("is.workflow.actions.choosefrommenu", GroupingIdentifier=group, WFControlFlowMode=0,
                       WFMenuPrompt="How was today?", WFMenuItems=moods))
    for m in moods:
        actions.append(act("is.workflow.actions.choosefrommenu", GroupingIdentifier=group, WFControlFlowMode=1,
                           WFMenuItemTitle=m, WFMenuItemAttributedTitle=text(m)))
        actions.append(act("is.workflow.actions.gettext", UUID=uid(), WFTextActionText=text(m)))
    actions.append(act("is.workflow.actions.choosefrommenu", GroupingIdentifier=group, WFControlFlowMode=2, UUID=menu_end))

    asks = {}
    prompts = [
        ("happened", "What happened today?"),
        ("mattered", "What mattered most, in one line?"),
        ("grateful", "One thing you are grateful for?"),
        ("forward", "What are you looking forward to tomorrow?"),
        ("answer", None),  # the question of the day
        ("context", "Anything for your inbox? Say skip if nothing."),
    ]
    for key, prompt in prompts:
        # The watch hides Ask for Input prompts, but shows a menu's prompt (the mood menu works),
        # so each question is a menu: Answer starts dictation, Skip sends "skip".
        g, end_uid = uid(), uid()
        asks[key] = end_uid
        title = ref(q_val, "Dictionary Value") if prompt is None else prompt
        actions.append(act("is.workflow.actions.choosefrommenu", GroupingIdentifier=g, WFControlFlowMode=0,
                           WFMenuPrompt=title, WFMenuItems=["Answer", "Skip"]))
        actions.append(act("is.workflow.actions.choosefrommenu", GroupingIdentifier=g, WFControlFlowMode=1,
                           WFMenuItemTitle="Answer", WFMenuItemAttributedTitle=text("Answer")))
        actions.append(act("is.workflow.actions.dictatetext", UUID=uid(), WFSpeechLanguage="en-US"))
        actions.append(act("is.workflow.actions.choosefrommenu", GroupingIdentifier=g, WFControlFlowMode=1,
                           WFMenuItemTitle="Skip", WFMenuItemAttributedTitle=text("Skip")))
        actions.append(act("is.workflow.actions.gettext", UUID=uid(), WFTextActionText=text("skip")))
        actions.append(act("is.workflow.actions.choosefrommenu", GroupingIdentifier=g, WFControlFlowMode=2, UUID=end_uid))

    post = uid()
    body = [("mood", ref(menu_end, "Menu Result")), ("question", ref(q_val, "Dictionary Value"))]
    body += [(k, ref(asks[k], "Menu Result")) for k, _ in prompts]
    actions.append(act("is.workflow.actions.downloadurl", UUID=post, WFURL=BASE + "/interview", WFHTTPMethod="POST",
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
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    out = sys.argv[1]
    BASE = need("WORKER_URL").rstrip("/")
    token = need("INTERVIEW_TOKEN")
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    old = os.umask(0o077)
    with open(out, "wb") as f:
        plistlib.dump(build(token), f, fmt=plistlib.FMT_BINARY)
    os.umask(old)
    print("built", out)
