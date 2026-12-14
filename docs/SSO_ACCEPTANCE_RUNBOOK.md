# OMA SSO Acceptance Runbook (OMA-019 – OMA-024)

Step-by-step acceptance procedure for workspace single sign-on (SSO) in OMA:
OIDC and SAML configuration, DNS domain verification, enforcement with a
break-glass administrator, just-in-time (JIT) provisioning with group→role
mapping, and deprovisioning.

> **No real secrets in this document.** Every value below is a placeholder.
> Client secrets and certificates are entered only in the OMA settings UI
> (write-only fields) or in your identity provider's admin console — never in
> tickets, chat, screenshots, or this file.

## 0. What you need before you start

| Item                                            | Who provides it | Notes                                                                                                                      |
| ----------------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| OMA workspace on a plan that includes SSO       | Workspace owner | If the plan does not include SSO, **Settings → Single sign-on (SSO)** shows the plan gate with an upgrade link to Billing. |
| Workspace administrator account in OMA          | Workspace owner | Only administrators (`tenant.manage`) can view or change SSO settings.                                                     |
| Company email domain (e.g. `company.com`)       | IT admin        | The domain your team signs in with. One SSO configuration per workspace.                                                   |
| DNS access for that domain                      | IT / DNS admin  | Needed to add the TXT verification record.                                                                                 |
| Identity provider (IdP) admin access            | IT admin        | Google Workspace super admin, Microsoft Entra ID admin, or Okta org admin, depending on provider.                          |
| A test user in the IdP                          | IT admin        | A non-admin account on the company domain, ideally in a test group.                                                        |
| A second OMA member to act as break-glass admin | Workspace owner | Must be an existing workspace member with a known password. Required before enforcement can be turned on.                  |

Values OMA gives you (copy them from **Settings → Single sign-on (SSO)**;
they are shown in copyable fields):

- **OIDC redirect URI** — register this exact URI in your IdP app.
- **SAML ACS URL** and **SP entity ID / audience** — enter these in your IdP SAML app.

Values you give OMA (from your IdP, per provider below):

- OIDC: issuer URL, client ID, client secret (endpoint overrides only if your
  IdP has no discovery document).
- SAML: IdP metadata URL, and/or entity ID + SSO URL + signing certificate (PEM).

## 1. Common flow (all providers)

1. Sign in to OMA as a workspace administrator.
2. Open **Settings → Single sign-on (SSO)**.
   - If you see the plan gate instead of the form, the workspace plan does not
     include SSO. Upgrade via the Billing link, then return here.
3. Enter the **company domain** (e.g. `company.com`, no `https://`, no `@`).
4. Choose the protocol: **OIDC** (recommended) or **SAML**.
5. Fill in the provider fields (sections 2–4) and **Save SSO settings**.
   - Client secret / certificate fields are write-only: after saving they show
     "Saved — leave blank to keep the current value". Leaving them blank on a
     later save keeps the stored value.
6. Click **Test connection** and confirm every check passes (discovery/metadata
   reachable, signing keys/certificate valid, etc.). Fix any failing check
   before continuing — see Troubleshooting.
7. Verify the domain (section 5). SSO sign-in stays blocked until the domain
   is verified.
8. Turn on **Enable SSO for this domain** and save.
9. Sign out (or use a private window), go to the OMA login page, choose
   **SAML SSO**, enter the company domain (or a work email on it), and confirm
   you are redirected to your IdP and back into OMA signed in.
   - The login page remembers the last SSO domain in this browser and
     prefills it next time.
10. Only after a successful SSO sign-in: configure JIT / group mapping
    (section 7) and, if required, enforcement (section 6).

## 2. Google Workspace (OIDC)

Prerequisite: Google Workspace admin access to Google Cloud Console for the
organization.

1. In Google Cloud Console, select/create the project that will own the OAuth
   client, then go to **APIs & Services → Credentials → Create credentials →
   OAuth client ID**.
2. Application type: **Web application**. Name it e.g. `OMA SSO`.
3. Under **Authorized redirect URIs**, add the **redirect URI** copied from
   OMA Settings → SSO (exact match, including path).
4. Create the client and note the **Client ID** and **Client secret**
   (shown once — store it in your password manager, not in a ticket).
5. In OMA Settings → SSO:
   - Protocol: **OIDC**
   - Issuer URL: `https://accounts.google.com`
   - Client ID / Client secret: from step 4
   - Endpoint overrides: leave blank (discovery fills them in)
6. Save, **Test connection**, then continue with domain verification
   (section 5) and the common flow steps 8–9.
7. Optional but recommended: in Google Admin, restrict the OAuth app to your
   organization and, if you use groups for role mapping, make sure the groups
   claim is available for your users.

Acceptance: a Workspace user on the verified domain signs in via SSO; a user
from a different Google domain is refused.

## 3. Microsoft Entra ID (OIDC)

Prerequisite: Entra ID admin (Application Administrator or higher) for the tenant.

1. In the Microsoft Entra admin center: **Identity → Applications → App
   registrations → New registration**.
2. Name: `OMA SSO`. Supported account types: **Accounts in this organizational
   directory only** (single tenant) unless you deliberately need multi-tenant.
3. Redirect URI: platform **Web**, value = the **redirect URI** copied from
   OMA Settings → SSO.
4. After registering, note the **Application (client) ID** and the
   **Directory (tenant) ID** from the Overview page.
5. **Certificates & secrets → New client secret**: create one, set an expiry
   your IT policy allows, and copy the secret **Value** immediately (it is
   shown once). Calendar a rotation reminder before it expires.
6. **API permissions**: `openid`, `profile`, `email` (Microsoft Graph,
   delegated) are sufficient. Grant admin consent if your tenant requires it.
7. Optional, for group→role mapping: **Token configuration → Add groups
   claim** (security groups), so group IDs/names arrive in the token. Use the
   exact group values Entra sends as the group names in OMA's mapping.
8. In OMA Settings → SSO:
   - Protocol: **OIDC**
   - Issuer URL: `https://login.microsoftonline.com/<tenant-id>/v2.0`
     (replace `<tenant-id>` with your Directory (tenant) ID)
   - Client ID: Application (client) ID; Client secret: from step 5
   - Endpoint overrides: leave blank
9. Save, **Test connection**, verify the domain (section 5), enable, and run
   the sign-in test (common flow step 9).

Acceptance: an Entra user on the verified domain signs in via SSO; group
claims, if configured, produce the mapped OMA role (section 7).

## 4. Okta (OIDC and SAML)

Prerequisite: Okta org admin (or app admin) access.

### 4a. Okta OIDC

1. Okta Admin Console → **Applications → Create App Integration** →
   **OIDC – OpenID Connect** → **Web Application**.
2. Name: `OMA SSO`. Grant type: **Authorization Code**.
3. **Sign-in redirect URI**: the **redirect URI** copied from OMA Settings → SSO.
4. Assign the app to the people/groups who should get OMA access (start with a
   test group).
5. Note the **Client ID** and **Client secret** from the app's General tab.
6. In OMA Settings → SSO:
   - Protocol: **OIDC**
   - Issuer URL: `https://<your-okta-domain>` (e.g. `https://company.okta.com`;
     if you use a custom authorization server, use its issuer, e.g.
     `https://company.okta.com/oauth2/<auth-server-id>`)
   - Client ID / Client secret: from step 5
   - Endpoint overrides: leave blank
7. For group→role mapping, add a **groups claim** to the authorization server /
   app (Sign On → OpenID Connect ID Token → Groups claim) filtered to the
   groups you will map in OMA, using the exact group names.
8. Save in OMA, **Test connection**, verify domain, enable, sign-in test.

### 4b. Okta SAML

> **Status:** SAML assertion sign-in is live. OMA validates signed assertions
> server-side (signature, issuer, audience, conditions) with a vetted SAML
> library; unsigned or tampered assertions are refused. Still complete a real
> SAML sign-in test with a test group before enforcing SSO.

1. Okta Admin Console → **Applications → Create App Integration** → **SAML 2.0**.
2. Name: `OMA SSO`.
3. SAML settings:
   - **Single sign-on URL**: the **ACS URL** copied from OMA Settings → SSO
   - **Audience URI (SP Entity ID)**: the **SP entity ID** copied from OMA
   - Name ID format: **EmailAddress**; Application username: **Email**
   - Attribute statements (recommended): `email`, `firstName`, `lastName`,
     and a group attribute (e.g. `groups`) filtered to the groups you map.
4. Assign the app to a test group first.
5. From the app's **Sign On** tab, copy the **Metadata URL** (Identity Provider
   metadata). Alternatively collect the IdP **entity ID**, **SSO URL**, and
   **signing certificate** (PEM) individually.
6. In OMA Settings → SSO:
   - Protocol: **SAML**
   - IdP metadata URL: from step 5 (preferred), and/or entity ID + SSO URL +
     certificate
7. Save in OMA and **Test connection** (metadata reachable, certificate valid).
8. Verify the domain (section 5), enable SSO, and run the sign-in test
   (common flow step 9) before any enforcement. You can also give your IdP
   the SP metadata URL shown in OMA Settings → SSO (SP entity ID) to import
   the ACS URL and audience instead of typing them.

### 4c. Microsoft Entra ID SAML

1. Entra admin center → **Enterprise applications → New application → Create
   your own application** → name `OMA SSO` → **Integrate any other application
   you don't find in the gallery (Non-gallery)**.
2. **Single sign-on → SAML**:
   - **Identifier (Entity ID)**: the **SP entity ID** copied from OMA.
   - **Reply URL (Assertion Consumer Service URL)**: the **ACS URL** from OMA.
   - **Sign-on URL**: leave blank (OMA starts sign-in from its login page).
3. **Attributes & Claims**: ensure `emailaddress` (or NameID = user principal
   name/email) is sent; add a **groups claim** if you map groups to roles.
4. **SAML Certificates**: copy the **App Federation Metadata Url**, or download
   the **Certificate (Base64)** and note the **Login URL** + **Microsoft Entra
   Identifier** (entity ID).
5. Assign users/groups to the application (test group first).
6. In OMA Settings → SSO: protocol **SAML**, paste the metadata URL (preferred)
   and/or entity ID + SSO URL (Login URL) + certificate. Save, **Test
   connection**, verify domain, enable, sign-in test.

### 4d. Google Workspace SAML

1. Google Admin console → **Apps → Web and mobile apps → Add app → Add custom
   SAML app** → name `OMA SSO`.
2. Copy the **SSO URL**, **Entity ID**, and **Certificate** from Google (or
   download the IdP metadata).
3. Service provider details:
   - **ACS URL**: the **ACS URL** copied from OMA.
   - **Entity ID**: the **SP entity ID** copied from OMA.
   - **Name ID format**: EMAIL; **Name ID**: Basic Information → Primary email.
4. Attribute mapping (recommended): `email`, `firstName`, `lastName`, and a
   `groups` attribute if you map groups to roles.
5. Turn the app **ON** for a test organizational unit/group first.
6. In OMA Settings → SSO: protocol **SAML**, enter entity ID + SSO URL +
   certificate (or metadata URL). Save, **Test connection**, verify domain,
   enable, sign-in test.

## 5. DNS domain verification

1. Save the SSO configuration in OMA first — the **Domain verification**
   section then shows the **DNS TXT record name** and **value** to publish
   (copy buttons provided).
2. At your DNS provider, add a **TXT** record with exactly that name and value.
   - Do not add quotes around the value unless your DNS provider requires them.
   - If your provider appends the domain automatically, enter only the host
     part it expects; the fully qualified name must match what OMA shows.
3. Wait for propagation (minutes to a few hours depending on TTL/provider).
   You can check with `dig +short TXT <record-name>` or any DNS lookup tool.
4. Back in OMA Settings → SSO, click **Verify domain**.
   - Success: the section shows **Domain verified**.
   - Not found yet: re-check name/value for typos, confirm propagation, retry.
5. Keep the TXT record in place; removing it can un-verify the domain.

Acceptance: domain shows verified, and SSO sign-in for the domain is no longer
blocked with "domain not verified".

## 6. Enforcement + break-glass test

Only after a successful SSO sign-in test (common flow step 9):

1. In OMA Settings → SSO, turn on **Require SSO (enforce)**.
2. Choose a **break-glass administrator** — an existing member who keeps
   password sign-in even under enforcement. Enforcement cannot be saved
   without one. Make sure that person knows their OMA password and, ideally,
   has MFA/2FA enabled.
3. Save.
4. Test with a normal member on the company domain:
   - Password sign-in is refused with a message saying SSO is required and
     pointing to the SSO form.
   - SSO sign-in succeeds.
5. Test the break-glass path: the break-glass admin signs in with email +
   password successfully, opens Settings → SSO, and can turn enforcement off.
6. Decide deliberately: leave enforcement on only if both tests pass and the
   IdP is production-ready. Otherwise turn it off and fix the IdP first.

Acceptance: enforced members cannot use passwords, SSO works, and the
break-glass admin can always get in and disable enforcement.

## 7. JIT provisioning + group→role mapping test

1. In OMA Settings → SSO, turn on **Just-in-time provisioning**.
2. Add **group → role** mappings using the exact group values your IdP sends
   (Okta/Entra groups claim, Google groups where available). Roles:
   Administrator, Writer, Approver, Contributor, Guest. First matching group
   wins.
3. Set the **default role** for SSO users matching no group (choose the least
   privilege that works, e.g. Contributor or Guest).
4. Save.
5. Test with a brand-new IdP user (never invited to OMA) who is in a mapped
   group: SSO sign-in creates their OMA account automatically with the mapped
   role. Confirm in the members list.
6. Test with a new IdP user in no mapped group: they receive the default role.
7. Test with JIT **off**: a new IdP user is refused until invited — confirm the
   error tells them to contact the workspace administrator.

Acceptance: first SSO sign-in provisions the right role per group; unmapped
users get the default role; no account is created when JIT is off.

## 8. Deprovisioning test

1. Pick a disposable test member.
2. In OMA Settings → SSO → **Members**, click **Disable access** for them and
   confirm. (The workspace owner cannot be disabled here.)
3. Confirm the member is signed out and can no longer sign in — via SSO or
   password — and sees a message that their access was disabled and to contact
   the workspace administrator.
4. Confirm their existing content (posts, files) is untouched.
5. Also test the IdP side: deactivate/unassign the user in the IdP and confirm
   SSO sign-in then fails at the IdP. IdP deactivation plus OMA disable
   together are the full offboarding procedure.
6. Check **Recent SSO activity** in Settings → SSO shows the attempts/events.

Acceptance: disabled member cannot access the workspace by any method;
content remains; activity log reflects the events.

## 9. Troubleshooting

| Symptom                                                  | Likely cause                                                                     | Fix                                                                                                                                                                                     |
| -------------------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings → SSO shows a plan gate, no form                | Workspace plan does not include SSO                                              | Upgrade via Billing, then reopen Settings → SSO.                                                                                                                                        |
| "SSO is not configured for this company domain" on login | No saved/enabled config for that domain, or wrong domain typed                   | Check the domain in Settings → SSO matches the email domain exactly; enable SSO; retry from the SSO form.                                                                               |
| "Domain not verified"                                    | TXT record missing, wrong, or not propagated                                     | Re-copy name/value from Settings → SSO, check `dig +short TXT <name>`, wait, click **Verify domain** again.                                                                             |
| Test connection: discovery/metadata unreachable          | Wrong issuer/metadata URL, IdP app not published, or network restrictions        | Open the issuer's `/.well-known/openid-configuration` (OIDC) or metadata URL (SAML) in a browser; correct the URL; confirm the IdP app is active.                                       |
| Test connection: signing keys / certificate invalid      | Wrong JWKS URI override, expired/rotated IdP certificate, truncated PEM          | Clear endpoint overrides to use discovery; re-copy the full PEM including BEGIN/END lines; check certificate expiry in the IdP.                                                         |
| IdP error: redirect URI mismatch                         | Redirect URI in IdP differs from OMA's (scheme, path, trailing slash)            | Copy the redirect URI from OMA Settings → SSO into the IdP exactly; no extra URIs needed.                                                                                               |
| SAML: audience / entity ID mismatch                      | SP entity ID in IdP differs from OMA's                                           | Copy SP entity ID and ACS URL from OMA into the IdP SAML app exactly.                                                                                                                   |
| "SSO sign-in attempt expired"                            | Too long between starting SSO and returning, or stale tab                        | Start again from the login page SSO form.                                                                                                                                               |
| Password login refused: "SSO required"                   | Enforcement is on for the domain (expected)                                      | Sign in via SSO; if locked out, the break-glass admin signs in with password and disables enforcement.                                                                                  |
| Everyone locked out after enforcing                      | IdP misconfigured + enforcement on                                               | Break-glass admin signs in with password → Settings → SSO → turn off enforcement → fix IdP → re-test before re-enforcing.                                                               |
| New SSO user gets wrong role                             | Group claim missing/different values, mapping order                              | Inspect what group values the IdP actually sends; make mapping group names match exactly; first match wins; check default role.                                                         |
| New SSO user refused, JIT on                             | User not assigned to the IdP app, or email domain differs from configured domain | Assign the user/group to the IdP app; confirm their email domain equals the verified domain.                                                                                            |
| "Access disabled" after deprovisioning                   | Expected after Disable access                                                    | An administrator must restore access; IdP reactivation alone is not enough.                                                                                                             |
| Client secret stopped working                            | Secret expired/rotated in IdP (common in Entra ID)                               | Create a new secret in the IdP, paste it into OMA (write-only field), save, test connection.                                                                                            |
| "Identity provider response could not be verified"       | Assertion signature/issuer/audience/conditions rejected                          | Check the signing certificate in OMA matches the IdP's current one, SP entity ID + ACS URL copied exactly, IdP signs assertions (not only the response), and server clocks are in sync. |

## 10. Acceptance checklist (sign-off)

- [ ] Plan includes SSO; form visible to admins only (non-admin sees admin-only note).
- [ ] OIDC (Google / Entra / Okta) or SAML (Google / Entra / Okta) configured; **Test connection** all checks pass.
- [ ] Domain verified via DNS TXT; record left in place.
- [ ] SSO sign-in works from the login page; domain prefilled on return visit.
- [ ] Wrong-domain / unassigned user refused with a clear next step.
- [ ] JIT on: mapped group → correct role; unmapped → default role. JIT off: new user refused.
- [ ] Enforcement on: password refused for domain members; SSO works; break-glass password login works and can disable enforcement.
- [ ] Deprovision: disabled member signed out and blocked; content intact; activity log shows events.
- [ ] Secret/certificate rotation owner and expiry reminder recorded (values themselves stored only in the IdP/OMA/password manager).
