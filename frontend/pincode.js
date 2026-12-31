// Type a pincode, and the city and state fill in by themselves. Used on checkout, saved addresses and the support forms.
// knPin({ pin, city, state, say, done }): pin, city and state are the boxes (state can be left out).
// say(text, bad) shows a line under the pincode. done(names) runs after boxes were filled.
// Everything can still be changed by hand, and nothing here ever stops a form from being sent.
window.knPin = function (o) {
  var last = '', mine = '', timer, say = o.say || function () {}, digits = function () { return o.pin.value.replace(/\D/g, '').slice(0, 6); };
  function look() {
    var v = digits(); clearTimeout(timer);
    if (v.length < 6) { say(''); return; }
    if (v === last) return;
    timer = setTimeout(function () {
      var again = !!last; last = v;                                   // again: the pincode was changed, so the old city no longer fits
      fetch('/api/support/check-pincode?pincode=' + v).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (d) {
        if (digits() !== v) return;                                   // changed while we were asking
        if (!d.valid) { if (o.city.value === mine) o.city.value = mine = ''; say('We couldn’t find this pincode. Please check it.', true); return; }
        var did = [], city = o.city.value.trim();
        if (d.town ? !city || city === mine || again : city && city === mine) { o.city.value = mine = d.town || ''; if (d.town) did.push('city'); }
        if (o.state && d.state && Array.prototype.some.call(o.state.options, function (x) { return x.value === d.state; })) { if (o.state.value !== d.state) { o.state.value = d.state; did.push('state'); } }
        say([d.town, d.state].filter(function (x, i, a) { return x && a.indexOf(x) === i; }).join(', '));
        if (did.length && o.done) o.done(did);
      }).catch(function () { if (last === v) last = ''; });           // no answer: the boxes are filled by hand, as before
    }, 150);
  }
  o.pin.addEventListener('input', look); o.pin.addEventListener('change', look);
  look();
  return look;
};
