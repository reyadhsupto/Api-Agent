# Static HTML Pages

Place any standalone `.html` files (for example `food-calculator.html` or `dss.html`) in this directory (`STATIC_PAGES_DIR`, defaulting to `static_pages`).

They will automatically appear in the **Tools** section of the Api-Agent sidebar and render inside a sandboxed workspace view.

## Optional `manifest.json`

You can optionally add a `manifest.json` file in this directory to customize titles, descriptions, or ordering:

```json
[
  {
    "file": "food-calculator.html",
    "title": "Food Calculator",
    "hint": "Nutrition & portion helper",
    "order": 1,
    "enabled": true
  }
]
```
