"""Conservative readback for the experimental, image-routing-only MotionHarness macro.

No module import connects to Resolve. Native acceptance is deliberately separate
from this graph identity check; normal sync retains its previous support boundary.
"""
import hashlib
import json
import os

DATA_KEY = 'MotionHarness.Inspector.v1'
PRESENTATION = {'ViewInfo', 'CtrlWZoom', 'CtrlWShown', 'NameSet', 'ActiveTool', '__flags'}


def canonical(value):
    if isinstance(value, dict):
        return {str(key): canonical(item) for key, item in value.items() if key not in PRESENTATION}
    if isinstance(value, (tuple, list)):
        return [canonical(item) for item in value]
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    raise ValueError('unrecognized Fusion settings value')


def signature(value):
    return 'sha256:' + hashlib.sha256(json.dumps(canonical(value), ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def callbacks():
    return {name: 'local entry = dofile(comp:MapPath("Scripts:Utility/MHBridgeInspector.lua")); entry({ action = "%s", workspaceKey = tool:GetInput("MHWorkspaceKey"), sourceId = tool:GetInput("MHSourceId"), bindingId = tool:GetInput("MHBindingId") })' % action
            for name, action in (('MHEdit', 'edit'), ('MHMore', 'more'))}


def attrs(tool):
    data = tool.GetAttrs()
    if not isinstance(data, dict): raise ValueError('missing Fusion tool attributes')
    return data


def tool_name(tool): return attrs(tool).get('TOOLS_Name')
def tool_id(tool): return attrs(tool).get('TOOLS_RegID')


def settings(tool):
    saved = tool.SaveSettings()
    value = saved.get('Tools', {}).get(tool_name(tool)) if isinstance(saved, dict) else None
    if not isinstance(value, dict): raise ValueError('unrecognized Fusion tool serialization')
    return value


def connected_to(tool, name):
    input_ = tool.FindMainInput(1)
    output = input_.GetConnectedOutput() if input_ else None
    return bool(output and tool_name(output.GetTool()) == name)


def graph(comp, identity):
    tools = list((comp.GetToolList(False) or {}).values())
    expected = {'MediaIn1': 'MediaIn', 'MHBridge': 'MacroOperator', 'MediaOut1': 'MediaOut'}
    # Resolve includes macro children in GetToolList(False), unlike a top-level
    # tools-only list. Accept exactly that one documented child in either form.
    actual = {tool_name(t): tool_id(t) for t in tools}
    if len(tools) != len(actual) or actual not in (expected, {**expected, 'MHBridgePipe': 'PipeRouter'}):
        raise ValueError('not the isolated MotionHarness entry composition')
    by_name = {tool_name(t): t for t in tools}
    macro = by_name['MHBridge']
    children = list((macro.GetChildrenList(False) or {}).values())
    if len(children) != 1 or tool_id(children[0]) != 'PipeRouter' or tool_name(children[0]) != 'MHBridgePipe':
        raise ValueError('the macro contains an unknown image operation')
    if not connected_to(macro, 'MediaIn1') or not (connected_to(by_name['MediaOut1'], 'MHBridge') or connected_to(by_name['MediaOut1'], 'MHBridgePipe')):
        raise ValueError('the native image route differs from the MotionHarness template')
    own = settings(macro)
    for group, key, source in (('Inputs', 'MainInput1', 'Input'), ('Outputs', 'MainOutput1', 'Output')):
        link = own.get(group, {}).get(key, {})
        if link.get('SourceOp') != 'MHBridgePipe' or link.get('Source') != source:
            raise ValueError('the macro image interface was changed')
    fields = {'MHSchema': 1, 'MHWorkspaceKey': identity['workspaceKey'], 'MHSourceId': identity['sourceId'], 'MHBindingId': identity['bindingId'],
              'MHMediaPoolItemId': identity['mediaPoolItemId'], 'MHDatabaseId': identity['databaseId'], 'MHProjectId': identity['projectId']}
    if any(macro.GetInput(key) != value for key, value in fields.items()):
        raise ValueError('the macro ownership differs from the selected binding')
    controls = own.get('UserControls', {})
    if any(controls.get(key, {}).get('BTNCS_Execute') != code for key, code in callbacks().items()):
        raise ValueError('the Inspector callback was changed')
    return signature({tool_name(t): settings(t) for t in tools})


def read_entry(item):
    """An edited/foreign graph is unknown, even if it retains a MotionHarness display name."""
    try:
        if item.GetFusionCompCount() != 1: return None
        comp = item.GetFusionCompByIndex(1)
        receipt = comp.GetData(DATA_KEY) if comp else None
        if not isinstance(receipt, dict) or receipt.get('schemaVersion') != 1: return None
        identity = receipt['identity']
        media = item.GetMediaPoolItem()
        link = json.loads((media.GetThirdPartyMetadata() or {}).get('motionharness.bridge', 'null')) if media else None
        if (not isinstance(link, dict) or link.get('bindingId') != identity['bindingId'] or link.get('sourceId') != identity['sourceId']
                or media.GetUniqueId() != identity['mediaPoolItemId']): return None
        current = graph(comp, identity)
        if current != receipt.get('graphFingerprint'): return None
        return {**receipt, 'graphFingerprint': current}
    except (AttributeError, TypeError, ValueError, KeyError, RuntimeError):
        return None


def experimental_enabled():
    # This flag is for a later isolated acceptance run. The installer and button
    # launcher never set it, and current release behavior remains conservative.
    return os.environ.get('MH_BRIDGE_EXPERIMENTAL_INSPECTOR') == '1'


def unknown_effects(effects, supported):
    return [effect for effect in effects if not (str(effect.get('OTIO_SCHEMA', '')).startswith('Effect.')
            and effect.get('effect_name') == 'Resolve Effect' and effect.get('metadata', {}).get('Resolve_OTIO', {}).get('Effect Name') in supported)]
