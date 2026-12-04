# Privacy Policy

_Last updated: 2026-11-09_

This privacy policy describes how the **Kaikey** browser extension
("Kaikey", "we", "the extension") handles user data. Kaikey is an open-source
helper extension for KAIST push authentication and Korea University email
OTP authentication. Users must already have the relevant accounts. Kaikey
is not affiliated with, endorsed by, or operated by either university.

## What data Kaikey handles

Kaikey processes the following data, all of which is generated or supplied
by the user during normal use of KAIST's own 2FA flow:

- The user's KAIST ID (the `display_nm` field embedded in the registration
  QR code that the user uploads).
- The per-device cryptographic key generated when completing KAIST's standard
  push-authenticator registration handshake (an EC P-256 key pair).
- Registration metadata returned by KAIST's authentication server during
  registration (`site_id`, `sln_uu_id`, the server RSA public key, the
  registration token).
- A single boolean preference for whether auto-login is enabled.

When Korea University email OTP automation is enabled, it also handles:

- The configured personal Daum/Hanmail/Kakao email address and an enable preference.
- Mailbox account addresses and recent inbox metadata while an authentication request is active.
- Bodies of new matching Korea University OTP candidates and their six-digit codes,
  processed transiently to authenticate the current SSO session.
- Temporary request, tab/document, expiry and mailbox-message IDs used to prevent
  old messages or another tab's authentication from being selected.

## Where the data is stored

KAIST registration state and the Korea University email address and enable
preference are stored in `chrome.storage.local`. Temporary Korea University
request state and status are stored in `chrome.storage.session`. Mail bodies
and OTPs are never persisted or logged. Cookies remain managed by the browser;
the extension uses the mail tab's existing session without copying cookies or
storing a mail password. Authentication codes are sent only to Korea University's
SSO server, using its normal email OTP verification flow.

## Network requests

Kaikey only contacts the following hosts:

- `https://sso.kaist.ac.kr/*` – KAIST's official Single Sign-On server. Used
  to complete registration, query pending push challenges, and submit
  approval responses through the same public endpoints used by KAIST's
  official mobile app (`api/app/regist/check`, `api/app/regist`,
  `api/app/auth/check`, `api/app/auth`).
- `https://klms.kaist.ac.kr/*` – KAIST's Learning Management System. Used
  only to follow the SSO login link that the page itself displays at
  `https://klms.kaist.ac.kr/login/ssologin.php`.
- `https://sso.korea.ac.kr/*` – Korea University's SSO server. Used to switch
  to registered email authentication, request and verify an OTP, and submit
  the existing authenticated login form.
- `https://mail.daum.net/*` and `https://mail.kakao.com/*` – the configured
  mailbox. The extension makes read-only, same-origin GET requests while
  an OTP request is active. It does not send, delete, move or mark mail read.

Kaikey does not contact an intermediary server, analytics provider or
tracking service. No data is transmitted to the extension authors.

## What Kaikey does not do

- Kaikey does not store or read your university or mailbox passwords. The
  existing SSO form is submitted to the university after OTP verification.
- Kaikey does not bypass two-factor authentication. Approval is only sent
  when the digits displayed by KAIST's own 2FA challenge page match the
  digits derived from the server-provided challenge.
- Kaikey's content scripts operate only on the hosts listed above.
- Kaikey does not load or execute any remote JavaScript or WebAssembly. All
  code that runs is bundled inside the published extension package.

## Data retention and deletion

The data remains in your browser until you remove it. You can delete it at
any time by removing the extension from `chrome://extensions`. "Logout"
in the KAIST tab removes KAIST registration state. Korea University's
"자동 인증 끄기" stops automation while retaining the configured address.
Temporary request state is removed on completion, cancellation, settings changes
or when its tab closes or navigates. Expired state is ignored and replaced by a
new request; browser shutdown clears session storage. Removing the extension
also clears its local storage.

## Optional personal KAIST approval server

The optional self-hosted server is separate from the browser extension.
If you import an encrypted Kaikey export, the server decrypts it locally and
stores the device registration and EC private key in its owner's private
configuration directory (directory mode 700, file mode 600). The server needs
the decrypted key to approve requests while unattended. It also stores a
random access token in that file. It does not store the export passphrase.

Your other devices submit the access token and the two digits shown by KAIST
to your personal server over Tailscale Serve HTTPS. The server checks KAIST's
pending challenge and approves only when the digits match. It contacts the
KAIST SSO endpoints directly, with no author-operated service. Request tokens
and rate-limit state are held temporarily in memory; authentication digits,
access tokens, and private keys are not logged. The browser can optionally
remember the access token in session storage for that tab.

If you enable Telegram approval, the server also stores your bot token and
the paired Telegram user/chat IDs in the same private configuration file.
It receives new messages from `https://api.telegram.org` using long polling
and sends approval results only to the paired private chat. Two-digit codes
and bot replies pass through Telegram's service; bot chats are not end-to-end
encrypted secret chats. University passwords and device private keys are never
sent to Telegram. Codes and bot tokens are not logged. Pending message IDs
remain in memory, and messages queued while the service is stopped are skipped
on restart. Telegram setup disables the web approval listener after restart.

Uninstalling the LaunchAgent does not delete the server configuration. To
remove server-held data, also delete its `Kaikey Server` Application Support
directory. Revoke the registered device in KAIST to invalidate copied keys.

## Children's data

Kaikey is intended for KAIST account holders. Kaikey does not knowingly
collect data from children.

## Contact

For questions about this policy, please open an issue at
<https://github.com/predict-woo/kaikey-extension/issues>.
