// In the hub, the documentation follows the look chosen in Cairn's Settings. The hub leaves the accent in
// this origin's localStorage ("cairn-docs-accent") and the theme under Starlight's own key ("starlight-theme"),
// which Starlight reads by itself. Elsewhere (another host) nothing is stored and the defaults apply.
try {
  var accent = localStorage.getItem('cairn-docs-accent');
  if (accent === 'lagoon' || accent === 'twilight' || accent === 'sunrise') document.documentElement.dataset.accent = accent;
} catch (error) { /* storage is off: the default accent */ }
