# Standard scene parameters

## Declarations

In `mh.json`, add only the inputs worth adjusting. Keep keys stable. `label`
defaults to the key. Use `group` to organize fields in Studio. Select options
need distinct, nonempty string values.

```json
{
  "parameters": {
    "title": {"kind":"text", "default":"Sales"},
    "accent": {"kind":"color", "default":"#fa6720"},
    "speed": {"kind":"number", "default":1, "min":0.1, "max":3, "step":0.1, "group":"Motion"},
    "labels": {"kind":"boolean", "default":true},
    "order": {"kind":"select", "default":"asc", "options":[{"label":"Ascending","value":"asc"},{"label":"Descending","value":"desc"}]}
  }
}
```

`context.values` is the initial snapshot. Draw from the current read-only
`prepareFrame(time, values)` arguments, including when time stays the same.
Update derived layout or resources when inputs change. Keep `dispose` as usual.

## Tables

Use a unique text or number identity column. Each row has all declared columns.
Keep column keys and types stable. The default may be an empty array.

```json
{
  "parameters": {
    "data": {
      "kind":"table", "label":"Sales", "identity":"year",
      "columns": {
        "year":{"kind":"number", "default":2026},
        "sales":{"kind":"number", "default":0, "min":0}
      },
      "default":[{"year":2025,"sales":120},{"year":2026,"sales":160}]
    }
  }
}
```

Read plain objects with `values.data.map(row => row.sales)`. Recalculate scales
and labels after edits, including empty data.

## Saved edits

Inspect `mh inspect --view parameters` or filter with `--parameter speed`.
Changing a source default updates untouched inputs. An explicit Studio or CLI
edit keeps the saved value until reset. This applies to the whole table.
Use the CLI for saved changes and leave `document.json` to the host. Removing
a declaration removes its saved value. Make a checkpoint before restructuring
parameters.

```sh
mh param set speed --value 1.5
mh param set title --value '"Revenue"'
mh table import --json '{"parameter":"data","rows":[{"year":2026,"sales":180}]}'
mh param reset --json '{"parameters":[{"parameter":"speed"}]}'
```

Pass JSON payloads with `--file` on shells that strip double quotes. Check an
affected frame after editing.
