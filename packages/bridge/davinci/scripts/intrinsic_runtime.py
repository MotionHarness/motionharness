"""Recognize and refresh owned legacy generators for existing projects.

New clips use ordinary video; generator creation is no longer supported.
"""
import copy
import json

from inspector_runtime import callbacks, settings, signature, tool_id, tool_name, connected_to, canonical

DATA_KEY = 'HotionHarness.Intrinsic.v1'
TIME_INPUTS = ('GlobalIn', 'GlobalOut', 'ClipTimeStart', 'ClipTimeEnd')
FIELDS = {'MHSchema': 'schemaVersion', 'MHWorkspaceKey': 'workspaceKey', 'MHSourceId': 'sourceId',
          'MHBindingId': 'bindingId', 'MHMediaPoolItemId': 'mediaPoolItemId',
          'MHDatabaseId': 'databaseId', 'MHProjectId': 'projectId'}


def stable(value):
    # Fusion reloads Lua numbers as floats and adds table flags. Neither changes
    # the saved graph's meaning; preserve every substantive setting and value.
    if isinstance(value, dict): return {k: stable(v) for k, v in canonical(value).items()}
    if isinstance(value, list): return [stable(v) for v in value]
    if isinstance(value, float) and value.is_integer(): return int(value)
    return value


def tools_for(comp):
    tools = list((comp.GetToolList(False) or {}).values())
    expected = {'MHBridge': 'MacroOperator', 'HotionHarnessBackground': 'Background',
                'MediaOut1': 'MediaOut', 'HotionHarnessMedia': 'MediaIn'}
    actual = {tool_name(t): tool_id(t) for t in tools}
    if len(tools) != len(actual) or actual != expected:
        raise ValueError('native generator graph contains unknown or missing tools')
    by_name = {tool_name(t): t for t in tools}
    macro = by_name['MHBridge']
    children = list((macro.GetChildrenList(False) or {}).values())
    if len(children) != 1 or tool_name(children[0]) != 'HotionHarnessBackground' or tool_id(children[0]) != 'Background':
        raise ValueError('native generator controller children changed')
    own = settings(macro)
    if set(own.get('UserControls', {})) - {'__flags'} != set(FIELDS) | {'MHProjectName', 'MHEdit', 'MHMore'}:
        raise ValueError('native generator controls changed')
    for key, code in callbacks().items():
        if own['UserControls'][key].get('BTNCS_Execute') != code:
            raise ValueError('native generator button callback changed')
    if own.get('Outputs', {}).get('MainOutput1', {}).get('SourceOp') != 'HotionHarnessBackground':
        raise ValueError('native generator interface changed')
    return by_name


def graph(comp, identity, media):
    by_name = tools_for(comp)
    macro, image = by_name['MHBridge'], by_name['HotionHarnessMedia']
    if any(macro.GetInput(key) != identity[field] for key, field in FIELDS.items()):
        raise ValueError('native generator binding identity changed')
    if image.GetInput('MediaSource') != 'MediaPool' or image.GetInput('MediaID') != media.GetMediaId():
        raise ValueError('native generator no longer reads its bound media pool item')
    if not connected_to(by_name['MediaOut1'], 'HotionHarnessMedia'):
        raise ValueError('native generator image route changed')
    values = {tool_name(t): copy.deepcopy(settings(t)) for t in by_name.values()}
    # ReplaceClip updates Resolve's generated media cache. The referenced native
    # MediaID and the independent media-pool readback remain mandatory above.
    cache = values['HotionHarnessMedia'].get('CustomData', {})
    cache.pop('MediaProps', None)
    cache.pop('MEDIA_ID', None)
    for name in ('HotionHarnessBackground', 'HotionHarnessMedia'):
        time_keys = TIME_INPUTS if name == 'HotionHarnessMedia' else TIME_INPUTS[:2]
        for key in time_keys:
            value = values[name].get('Inputs', {}).pop(key, None)
            if value and set(value) - {'__ctor', '__flags', 'Value'}:
                raise ValueError('native generator has an animated or expressed time mapping')
    child = values['MHBridge'].get('Tools', {}).get('HotionHarnessBackground', {})
    for key in TIME_INPUTS[:2]:
        child.get('Inputs', {}).pop(key, None)
    return signature(stable(values))


def read_entry(item, media_index):
    try:
        if item.GetMediaPoolItem() or item.GetFusionCompCount() != 1:
            return None
        comp = item.GetFusionCompByIndex(1)
        receipt = stable(comp.GetData(DATA_KEY))
        if not isinstance(receipt, dict) or receipt.get('schemaVersion') != 1:
            return None
        identity = receipt['identity']
        media = media_index.get(identity['mediaPoolItemId'])
        if not media:
            return None
        link = json.loads((media.GetThirdPartyMetadata() or {}).get('motionharness.bridge', 'null'))
        if not isinstance(link, dict) or any(link.get(key) != identity[key] for key in ('sourceId', 'bindingId')):
            return None
        current = graph(comp, identity, media)
        if current != receipt.get('graphFingerprint'):
            return None
        image = comp.FindTool('HotionHarnessMedia')
        props, attrs = media.GetClipProperty(), comp.GetAttrs()
        width, height = (int(v.strip()) for v in props['Resolution'].lower().split('x'))
        fmt = comp.GetPrefs('Comp.FrameFormat')
        if (fmt['Width'] != width or fmt['Height'] != height or abs(fmt['Rate'] - float(props['FPS'])) > 0.0001
                or any(fmt[key] != 3 for key in ('DepthFull', 'DepthPreview', 'DepthInteractive'))
                or fmt['AspectX'] != 1 or fmt['AspectY'] != 1):
            return None
        left, right = attrs['COMPN_GlobalStart'], attrs['COMPN_GlobalEnd'] + 1
        a, b = image.GetInput('GlobalIn'), image.GetInput('GlobalOut')
        if (a != image.GetInput('ClipTimeStart') or b != image.GetInput('ClipTimeEnd')
                or not 0 <= a <= left < right <= b + 1 <= int(props['Frames'])
                or left != item.GetLeftOffset() or right - left != item.GetEnd() - item.GetStart()):
            return None
        return {**receipt, 'graphFingerprint': current}
    except (AttributeError, TypeError, KeyError, ValueError, RuntimeError):
        return None


def refresh_media(item, media):
    """Refresh only our MediaIn reference, never the controller/macro."""
    comp = item.GetFusionCompByIndex(1)
    image = comp.FindTool('HotionHarnessMedia')
    mapping = {key: image.GetInput(key) for key in TIME_INPUTS}
    loop = image.GetInput('Loop')
    image.SetInput('MediaID', '')
    image.SetInput('MediaID', media.GetMediaId())
    # Rebinding also restores Resolve's one-frame Loop default. Restore the
    # proved loop state before restoring its range.
    image.SetInput('Loop', loop)
    for key, value in mapping.items():
        image.SetInput(key, value)
