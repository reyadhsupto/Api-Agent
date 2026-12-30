# Passing values between flow steps

A flow test case runs several requests in order. Later requests often need something an earlier one returned. For example, a sign-in returns a token that later requests must send, or a create request returns the new item's id.

This guide shows how to pass those values along. It also covers saved variables such as `{{base_url}}`.

All of this happens in **Test Cases**:

1. Open a flow case.
2. Go to the **Steps** tab.
3. Select the expand button (top right of the panel) for more room.

The screenshots use this three-step flow:

| Step | Request | Returns |
| --- | --- | --- |
| 1 Login | `POST {{base_url}}/login` | `{"access_token": "eyJhbG...", "user": {"id": 7}}` |
| 2 Create item | `POST {{base_url}}/items` | `{"id": "42", "title": "Lamp"}` |
| 3 Read item | `GET {{base_url}}/items/{id}`, header `Authorization: Bearer {{token}}` | the item |

## Which kind of value do I need?

| You want to... | Use | Where |
| --- | --- | --- |
| Use a fixed value such as the server address or an API key | A **saved variable**, written `{{name}}` | Environment or collection in API Workspace. See [Saved variables](#saved-variables). |
| Use something an earlier step **returned**, such as a token or a new id | A **value from an earlier response** | The step's **Use earlier responses** tab, described below. |

Rule of thumb: if the value is only known once the flow is running, it comes from an earlier response.

## Where to set it up

Set it up on the step that **needs** the value, not on the step that returns it.

1. On the **Steps** tab, open the step's card.
2. Open the **Use earlier responses** tab.

![The Use earlier responses tab on step 2, before any value is added](screenshots/flow-data-01-empty-tab.png)

Step 1 has no earlier step, so its tab only explains that later steps can use what it returns.

## The three choices

Each value is a small card with three numbered choices. Read it as a sentence: **take** this field, **use it for** that part of the request, **send it as** this format.

| Choice | What you pick | Example |
| --- | --- | --- |
| **1 Take** | The earlier step, then the field in its response | From step 1 · Login, `$.access_token` |
| **2 Use it for** | The part of this request that gets the value | `{{token}}`, the `Authorization` header, `{id}` in the URL, or a new header |
| **3 Send it as** | The value as is, `Bearer ` plus the value, or your own format | `Bearer eyJhbG...` |

Under the card, **This step will send** shows the result before you run anything, for example `token: Bearer eyJhbG...`.

### 1 Take: choose the field

Select **Choose a field** to list the fields of the earlier step's response, with sample values. Click one to fill in the path. Long lists get a filter box.

![The field list for step 1, showing access_token, token_type, expires_in, user.id and user.name](screenshots/flow-data-02-choose-field.png)

The list comes from the first of these that exists:

1. The response from the last run in this session.
2. The last saved run of the case.
3. A saved response example for the step's request in API Workspace (successful examples first).
4. The response fields in the imported API description (names only, no sample values).

If none exists, the list explains how to get one: run the case once, or save a response example. You can also type the path yourself. See [Field paths](#field-paths).

Under the path, **Value in ...** shows the sample value it points to. If nothing appears, the path does not match the sample.

Values that look like credentials, such as tokens, passwords and secrets, are shortened in the editor (`eyJhbG…`). The run sends the full value.

### 2 Use it for: choose where the value goes

The list is built from the step's own request, in groups:

| Group | Means | Pick it when |
| --- | --- | --- |
| **Placeholders in this request** | Each `{{name}}` the request already uses. The hint says where, for example "Used in Authorization header". | The request already has a spot for the value, such as `Authorization: Bearer {{token}}` |
| **Headers** | Headers the request already has | You want to replace a header's whole value |
| **Query parameters** | Query parameters the request already has | You want to replace a parameter's value |
| **URL path** | Each `{id}`-style part of the URL | The value is an id in the URL |
| **Body fields** | Fields of the JSON body | You want to replace one field in the body |
| **Somewhere new** | A new header, query parameter, body field, a `{{placeholder}}` by name, or the whole body | The request has no spot for it yet. Type the name in the box that appears. |

Placeholders with no saved value are listed first, because they usually need filling. A placeholder marked **(saved)** already has a value from an environment or collection. A value from a response replaces it for this step only.

**`{{token}}` or a new header?** If the request already contains `{{token}}`, pick `{{token}}`; every place that uses it is filled. If the request doesn't mention the value yet, pick **A new header…** (or parameter, or body field) and type the name.

### 3 Send it as: choose the format

| Option | Value taken | Sent |
| --- | --- | --- |
| **The value** | `abc123` | `abc123` |
| **Bearer + value** | `abc123` | `Bearer abc123` |
| **Custom format** `Token {value}` | `abc123` | `Token abc123` |
| **Custom format** `order-{value}` | `42` | `order-42` |

In a custom format, `{value}` marks where the value goes.

Check the existing text around a placeholder. If the header is already `Bearer {{token}}`, choose **The value**, or the request sends `Bearer Bearer ...`. The preview shows this.

## Example 1: send the login token in a new header

Goal: step 2 must send the token from step 1 in a header named `token`, as `Bearer <token>`. Step 2's request has no such header yet.

1. Open step 2, then **Use earlier responses**.
2. Select **Add a value from an earlier step**.
3. **1 Take:** keep **From step 1 · Login**. Select **Choose a field**, then **access_token**.
4. **2 Use it for:** choose **A new header…** and type `token`.
5. **3 Send it as:** choose **Bearer + value**.
6. Check that **This step will send** reads `token: Bearer eyJhbG…`.
7. Select **Save**, or **Save and run**.

![Step 2 taking access_token from step 1 into a new header named token, sent as Bearer plus the value](screenshots/flow-data-03-new-header-bearer.png)

The step card now shows the chip **Uses: access_token from step 1 → token header**.

To send the standard header instead, type `Authorization` as the header name.

## Example 2: accept a suggestion

Goal: step 3 needs the token for its `Authorization: Bearer {{token}}` header and the new item's id for `{id}` in its URL.

Open step 3 and **Use earlier responses**. The panel matches the request's open spots with fields of earlier responses that have the same name. It then offers them under **Suggested from earlier responses**:

![Suggestions on step 3: access_token from step 1 for {{token}}, and id from step 2 for {id}](screenshots/flow-data-04-suggestions.png)

Select **Use it** on each suggestion. Each becomes a normal value card that you can check and change:

![Step 3 after accepting both suggestions, with previews Authorization: Bearer eyJhbG… and GET {{base_url}}/items/42](screenshots/flow-data-05-suggestions-used.png)

Two things to notice:

- The token comes from **step 1** and the id from **step 2**. A step can take values from **any** earlier step, not only the one just before it.
- The header already says `Bearer {{token}}`, so the suggestion sends **The value**. The preview confirms `Authorization: Bearer eyJhbG…`.

Suggestions only cover `{{placeholders}}` and URL `{id}` parts that the step doesn't yet fill from a response, and only when an earlier field has a matching name. A matching field is, for example, `token` ← `access_token`, or `id` ← `id`. For anything else, add the value yourself as in Example 1.

## Check a response field against a value from an earlier step

The **Field value** check can compare a response JSONPath with a value captured from an earlier step. First, in the current step's **Use earlier responses** tab, map a response field to `variables.NAME`. Then add a **Field value** check and set its expected value to `{{NAME}}`, or select the variable chip shown under the expected-value input.

For example, if step 1 returns `{"user":{"id":42}}`, step 2 can map `1:$.user.id` to `variables.user_id`. In step 2's **Checks** tab, set the path to `$.owner_id` and the expected value to `{{user_id}}`. At run time, Api-Agent resolves the expected value from step 1 before comparing it with step 2's response. An unmapped placeholder remains unresolved and the check fails with that placeholder shown as the expected value.

## Check the setup before running

Collapse the step cards to see the whole flow at once.

- **How data moves between steps** lists every link: which step gives which field, and to which step and spot.
- Each card shows **Gives** (green: fields later steps use) and **Uses** (orange: values it takes from earlier steps).

![The Steps tab with the How data moves between steps summary and Gives and Uses chips on each card](screenshots/flow-data-06-summary.png)

A step's **Request** tab marks what the run fills in later. In the picture, `token = from step 1` and `{id} = from step 2` appear in orange. Values known now, such as `base_url = https://staging.shop.test`, appear in green.

![Step 3's Request tab showing base_url's value, token from step 1, and {id} from step 2](screenshots/flow-data-08-request-values.png)

## Check what was sent after running

Select **Save and run**. On the **Result** tab, open a step and then **Request headers**, **Request body** or the query parameters. These show exactly what the step sent:

![The Result tab with step 2's request headers, including token: Bearer and the full token](screenshots/flow-data-07-result-headers.png)

After a run, **Choose a field** lists the fields from that run's responses.

## Saved variables

Write a saved variable as `{{name}}` anywhere in a step's request: the URL, a query parameter, a header, the body or a form field. A run fills it in the same way **Send** does in API Workspace:

1. The **active environment** is used first.
2. If the environment doesn't define the name, the step's **collection** is used. Each step uses its own saved request's collection.
3. If neither defines it, the placeholder is sent as written, for example `{{base_url}}/login`. Such requests usually fail.

The panel shows the values a run would use. In URLs and under the URL field, values appear in green, for example `base_url = https://staging.shop.test`. Hover over a value to see where it comes from, such as "From the Staging environment". Credentials are masked as `••••••`, and a variable with no value is highlighted as **not set**.

To change a saved value, edit the environment or collection in API Workspace.

## Reference

### Field paths

A path reads the earlier step's JSON **response body** and starts with `$`. **Choose a field** writes it for you. In the field list, the leading `$.` is left out.

| Response | Path | Value |
| --- | --- | --- |
| `{"access_token": "abc"}` | `$.access_token` | `abc` |
| `{"data": {"user": {"id": 7}}}` | `$.data.user.id` | `7` |
| `{"items": [{"id": 1}, {"id": 2}]}` | `$.items[0].id` | `1` (first item) |
| `{"items": [{"id": 1}, {"id": 2}]}` | `$.items[-1].id` | `2` (last item) |
| `{"items": [{"id": 1}, {"id": 2}]}` | `$.items[*].id` | `[1, 2]` (all items) |

How taken values behave:

- **Values arrive as text.** `7` becomes `"7"` in a body field.
- **Lists stay lists.** A `[*]` result stays a list in a body field. In a header or query parameter it becomes JSON text.
- **Missing fields change nothing.** If the field is missing or empty, the header, parameter or field is not set, and a `{{placeholder}}` keeps its saved value.

### Rules

- **Each step sets up its own values.** A value is used only by the step that defines it, including `{{placeholder}}` values. If steps 2 and 3 both need the token, add it on both.
- **Only earlier steps can be used.** If a value reads its own step or a later one, the step is marked and Save is blocked.
- **Moving steps keeps the links.** **Move up** and **Move down** (in a step's ⋯ menu) keep each value pointing at the same step. If a move leaves a value reading a later step, the panel warns you and Save is blocked until you pick an earlier step.
- **Removing a step flags its values.** **Remove step** warns you first. Afterwards, values that came from it show "from a removed step" until you pick a new source.
- **Steps are copies.** Editing a step doesn't change the saved request in API Workspace. **Refresh from saved request** (⋯ menu) pulls in later changes and keeps your values and checks.
- **Auth settings and scripts don't run in test case runs.** They run only on **Send** in API Workspace.
  - In a flow, put the auth header in the step's request, for example `Authorization: Bearer {{token}}`, then fill `{{token}}` from an earlier response.
  - If a script saved a value, for example `pm.collectionVariables.set("token", ...)`, use a value from an earlier response on each step that needs it instead.

### Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| **Choose a field** says there is no response to choose from | The earlier step hasn't run and has no saved example | Run the case once, save a response example in API Workspace, or type the path |
| No **Value in ...** line under the path | The path doesn't match the sample response | Pick the field from **Choose a field** |
| The header is missing from the sent request (Result → Request headers) | The field was missing or empty in that run's response | Compare the path with the earlier step's response body |
| The header was sent as `abc` but `Bearer abc` was expected | **Send it as** is **The value** | Choose **Bearer + value** |
| The header was sent as `Bearer Bearer abc` | The request already says `Bearer {{token}}` and **Bearer + value** is chosen | Choose **The value** |
| `{{token}}` was sent literally | No saved `token`, and no value for `{{token}}` on this step | Add a value on this step and choose `{{token}}` under **Use it for** |
| URL shows `{{base_url}}` as **not set** | No value in the active environment or the step's collection | Add the variable in API Workspace, or switch environments |
| Save says a value must read an earlier step | A step was moved or removed | Open **Use earlier responses** on that step and pick an earlier step |
| A later step says **Not run** | The flow stops at the first failed step | Fix the earlier step's request or checks first |

### How values are stored

Values are saved on the step under `variable_mappings`. **Edit as JSON** on the request doesn't show them; the **Use earlier responses** tab writes them. Example 1 is stored as:

```json
{
  "from": "1:$.access_token",
  "to": "headers.token",
  "transform": "Bearer {value}"
}
```

- `from` is the step number, a colon, then the field path.
- `to` is one of these:

  | `to` | **Use it for** choice |
  | --- | --- |
  | `variables.NAME` | `{{NAME}}` |
  | `headers.NAME` | A header |
  | `request.query.NAME` | A query parameter |
  | `request.path.NAME` | `{NAME}` in the URL |
  | `request.body.FIELD` | A body field |
  | `request.body` | The whole body |

- `transform` is the format: absent for **The value**, `Bearer {value}` for **Bearer + value**, or your custom format.

Names may use letters, digits, `_`, `.` and `-`.
