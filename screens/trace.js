'use strict';
/* 画面: なぞる(1字)
   ・list/today 画面が api.save('cur', code) に置いた字を、data/kanji.js(window.MOJI_KANJI・1026字)から引く
   ・「つぎの字へ」は同じ年(grade)の中で配当表の順に進む(1年の80字なら前と同じ順)。
     その年の最後の字のあとは、同じ年の最初の字に戻る(ほかの年へは移らない・「おわり」の知らせや数は出さない。README に記載)
   ・SVG(viewBox 0 0 109 109・KanjiVG座標)に全画を薄い線で描き、いまの画だけ stroke-dasharray のアニメで1画ずつ動かす
   ・その上に canvas を重ねて ゆびで なぞれる(判定はしない。「つぎの画」で進む)
   ・読み上げ = api.speak(画面の順に 音、訓 を続けて読む。例「サン、やま」。読みが無ければ字そのもの。日本語 ja-JP)
   ・「できた」= moji.today に字を入れるだけ(点数・累計・達成率・失敗音なし)
   ・はじめから ぜんぶ 見る(110): 1画めから順に自動で進む。よみあげの はやさ「ゆっくり」のときは ゆっくり。動きを減らす設定では 1画ずつ 静止で出す
   ・お手本を けして 書く(111): 字とお手本を隠して書き、「かさねて 見る」で線の上に重ねる(採点しない)
   ・れんしゅうする字(112)から開いたとき(moji.from='mine')は、「つぎの字へ」が 選んだ順に進む */
(function(){
  var NS = 'http://www.w3.org/2000/svg';
  var playTimer = 0;   /* 「はじめから ぜんぶ 見る」の次の画まで(画面をまたいで1本だけ) */

  function todayKey(){
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  /* 疑似DOM(スモーク)には createElementNS が無いので退避 */
  function svgEl(tag){
    return (typeof document.createElementNS === 'function') ? document.createElementNS(NS, tag) : document.createElement(tag);
  }
  function findKanji(code){
    var data = window.MOJI_KANJI || [];
    for(var i = 0; i < data.length; i++) if(data[i].code === code) return { k: data[i], i: i };
    return null;
  }
  /* よみあげの文(2026-09-29 点検の直し moji-15・案A): 画面に出ている順(音 → 訓)に続けて読む。例 山 =「サン、やま」。
     1つの欄に読みが複数あるときも画面の順のまま読点で区切る。送りがなの括弧は外す。読みが1つも無い字は字そのものを読む */
  function readingOf(k){
    var parts = [];
    [k.on, k.kun].forEach(function(v){
      String(v || '').split(/[、,，・\/／\s]+/).forEach(function(r){
        r = r.replace(/[()（）]/g, '');
        if(r) parts.push(r);
      });
    });
    return parts.length ? parts.join('、') : String(k.char || '');
  }
  function brandColor(){
    try{
      if(typeof getComputedStyle === 'function'){
        var cs = getComputedStyle(document.body);
        var v = cs.getPropertyValue('--trace-ink') || cs.getPropertyValue('--brand');   /* 白地の台に載せる色(くろテーマは濃い緑・2026-10-30) */
        if(v && v.trim()) return v.trim();
      }
    }catch(_){}
    return '#2e9e6b';
  }

  window.SCREENS.register('trace', {
    render: function(c, api){
      var T = api.T;
      clearTimeout(playTimer); playTimer = 0;
      c.appendChild(api.el('h1', 'scr-title', T('screen.trace.title')));

      var code = api.load('cur', null);
      var found = code ? findKanji(code) : null;
      if(!found){
        c.appendChild(api.el('p', 'empty', T('screen.trace.noSel')));
        var go = api.el('button', 'btn primary wide', T('screen.trace.toList'));
        api.Tap.bind(go, function(){ api.go('list'); });
        c.appendChild(go);
        return;
      }
      var k = found.k, m = k.strokes.length, idx = 0;

      /* ---- 字と読み ---- */
      var head = api.el('div', 'trace-head');
      var bigChar = api.el('div', 'trace-char', k.char);
      head.appendChild(bigChar);
      var rd = api.el('div', 'trace-readings');
      var sep = T('screen.trace.sep');   // ja/zh は全角「：」、ほかは「: 」(fr は「 : 」)
      rd.appendChild(api.el('div', 'reading', T('screen.trace.on') + sep + (k.on || T('screen.trace.none'))));
      rd.appendChild(api.el('div', 'reading', T('screen.trace.kun') + sep + (k.kun || T('screen.trace.none'))));
      /* 読み上げの道が無い端末ではボタンを出さない。Play版(ネイティブ)で声が出せなかったときは知らせる */
      if(api.canSpeak()){
        var sp = api.el('button', 'btn', '🔊 ' + T('screen.trace.speak'));
        api.Tap.bind(sp, function(){
          /* 速さはせっていで ふつう(0.9・前からの速さ)/ ゆっくり(0.65)。0.5.10 */
          api.speak(readingOf(k), { lang:'ja', rate:(api.getExtra('speakRate', 0) === 1 ? 0.65 : 0.9), onerror: function(){ api.toast(T('screen.trace.noVoice')); } });
        });
        rd.appendChild(sp);
      }
      head.appendChild(rd);
      c.appendChild(head);

      /* ---- 何画めか(進み具合の表示。点数ではない) ---- */
      var lbl = api.el('p', 'trace-stroke');
      c.appendChild(lbl);

      /* ---- 舞台: SVG(お手本) + canvas(なぞり) ---- */
      /* お手本の太さ・濃さ(せってい・各2段階)。値が 1 のときだけ ふとい / こい(0.5.10) */
      var stage = api.el('div', 'trace-stage' + (api.getExtra('traceW', 0) === 1 ? ' tw1' : '') + (api.getExtra('traceInk', 0) === 1 ? ' ti1' : ''));
      var svg = svgEl('svg');
      svg.setAttribute('viewBox', '0 0 109 109');
      svg.setAttribute('class', 'trace-svg');
      svg.setAttribute('aria-hidden', 'true');
      var paths = [];
      k.strokes.forEach(function(d, i){
        var p = svgEl('path');
        p.setAttribute('d', d);
        p.setAttribute('fill', 'none');
        p.setAttribute('stroke-linecap', 'round');
        p.setAttribute('stroke-linejoin', 'round');
        p.setAttribute('class', 'st-todo');
        svg.appendChild(p);
        paths.push(p);
      });
      var dot = svgEl('circle');   // いまの画の書き出し位置
      dot.setAttribute('r', '3.2');
      dot.setAttribute('class', 'st-dot');
      svg.appendChild(dot);
      stage.appendChild(svg);

      var cv = api.el('canvas', 'trace-canvas');
      cv.style.touchAction = 'none';
      stage.appendChild(cv);
      c.appendChild(stage);
      var how = api.el('p', 'hint', T('screen.trace.how'));
      c.appendChild(how);

      /* ---- canvas(ゆびの線) ---- */
      var ctx = null, drawing = null, cvSize = 0;
      function fit(){
        /* 台の枠(border)の内側 = canvas の表示幅で測る(台の外枠で測ると内部が表示より大きくなり、線が指からずれる) */
        var w = Math.max(1, Math.round(cv.clientWidth || (cv.getBoundingClientRect ? cv.getBoundingClientRect().width : 0) || 300));
        var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
        if(w === cvSize) return;
        cvSize = w;
        cv.width = Math.round(w * dpr); cv.height = Math.round(w * dpr);
        ctx = cv.getContext('2d');
        if(ctx && ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if(ctx){ ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(6, w * 0.07); ctx.strokeStyle = brandColor(); }
      }
      function pos(e){
        var r = cv.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
      }
      function clearCanvas(){
        if(!ctx) return;
        ctx.clearRect(0, 0, cvSize, cvSize);
      }
      cv.addEventListener('pointerdown', function(e){
        if(!e.isPrimary) return;
        fit();
        if(!ctx) return;
        if(e.preventDefault) e.preventDefault();
        drawing = e.pointerId;
        var p = pos(e);
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + 0.1, p.y + 0.1); ctx.stroke();
      });
      cv.addEventListener('pointermove', function(e){
        if(drawing === null || e.pointerId !== drawing || !ctx) return;
        if(e.preventDefault) e.preventDefault();
        var p = pos(e);
        ctx.lineTo(p.x, p.y); ctx.stroke();
      });
      function endDraw(e){ if(drawing !== null && (!e || e.pointerId === drawing)) drawing = null; }
      cv.addEventListener('pointerup', endDraw);
      cv.addEventListener('pointercancel', endDraw);
      cv.addEventListener('pointerleave', endDraw);

      /* ---- お手本の表示と1画アニメ ---- */
      var playing = false;
      function calmMotion(){ try{ return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }catch(_){ return false; } }
      /* 続けて見るときの 1画の秒数。はやさの設定(よみあげの はやさ)が「ゆっくり」なら ゆっくり */
      function playSec(){ return api.getExtra('speakRate', 0) === 1 ? 2 : 1.3; }
      function animateCurrent(){
        var p = paths[idx];
        if(!p) return;
        var sec = playing ? playSec() : 1.3;
        try{
          if(typeof p.getTotalLength !== 'function') return;
          var L = p.getTotalLength();
          p.style.transition = 'none';
          p.style.strokeDasharray = String(L);
          p.style.strokeDashoffset = String(L);
          if(typeof p.getPointAtLength === 'function'){
            var pt = p.getPointAtLength(0);
            dot.setAttribute('cx', String(pt.x)); dot.setAttribute('cy', String(pt.y));
            dot.style.display = '';
          }
          if(playing && calmMotion()){ p.style.strokeDasharray = ''; p.style.strokeDashoffset = ''; return; }   /* 動きを減らす設定: 静止で */
          p.getBoundingClientRect();   // 反映を確定させてから動かす
          requestAnimationFrame(function(){
            p.style.transition = 'stroke-dashoffset ' + sec + 's ease-out';
            p.style.strokeDashoffset = '0';
          });
        }catch(_){}
      }
      function paint(){
        stage.classList.remove('trace-ok');   // 画を動かしたら「できた」の色はもどす(0.5.10)
        paths.forEach(function(p, i){
          p.setAttribute('class', i < idx ? 'st-done' : (i === idx ? 'st-cur' : 'st-todo'));
          if(i !== idx){ p.style.transition = 'none'; p.style.strokeDasharray = ''; p.style.strokeDashoffset = ''; }
        });
        lbl.textContent = T('screen.trace.stroke').replace('{n}', String(idx + 1)).replace('{m}', String(m)) + (idx === m - 1 ? ' ' + T('screen.trace.last') : '');
        prevB.disabled = (idx === 0);
        nextB.disabled = (idx >= m - 1);
        nextB.classList.toggle('hidden', idx >= m - 1);
        doneB.classList.toggle('hidden', idx < m - 1);
        animateCurrent();
      }

      /* ---- 操作 ---- */
      /* 右から左(ar)では「まえ」が右・「つぎ」が左なので、矢印の向きも入れ替える */
      var BACK = api.rtl ? '▶' : '◀', FWD = api.rtl ? '◀' : '▶';
      var row1 = api.el('div', 'btn-row');
      var prevB = api.el('button', 'btn', BACK + ' ' + T('screen.trace.prev'));
      var nextB = api.el('button', 'btn primary', T('screen.trace.next') + ' ' + FWD);
      var doneB = api.el('button', 'btn primary', '✓ ' + T('screen.trace.done'));
      api.Tap.bind(prevB, function(){ stopPlay(); if(idx > 0){ idx--; paint(); } });
      api.Tap.bind(nextB, function(){ stopPlay(); if(idx < m - 1){ idx++; paint(); } });
      row1.appendChild(prevB); row1.appendChild(nextB); row1.appendChild(doneB);
      c.appendChild(row1);

      var row2 = api.el('div', 'btn-row');
      var replayB = api.el('button', 'btn', T('screen.trace.replay'));
      var clearB = api.el('button', 'btn', T('screen.trace.clear'));
      api.Tap.bind(replayB, function(){ stopPlay(); animateCurrent(); });
      api.Tap.bind(clearB, function(){ clearCanvas(); stage.classList.remove('trace-ok'); });
      row2.appendChild(replayB); row2.appendChild(clearB);
      c.appendChild(row2);

      /* ---- はじめから ぜんぶ 見る(110)・お手本を けして 書く(111) ---- */
      var row3 = api.el('div', 'btn-row');
      var playB = api.el('button', 'btn play-all', T('screen.trace.playAll'));
      var hideB = api.el('button', 'btn hide-model', T('screen.trace.hideModel'));
      row3.appendChild(playB); row3.appendChild(hideB);
      c.appendChild(row3);
      function stopPlay(){
        clearTimeout(playTimer); playTimer = 0;
        if(!playing) return;
        playing = false;
        playB.textContent = T('screen.trace.playAll');
      }
      function playStep(){
        playTimer = setTimeout(function(){
          if(c.classList.contains('hidden') || idx >= m - 1){ stopPlay(); return; }
          idx++; paint(); playStep();
        }, playSec() * 1000 + 400);
      }
      api.Tap.bind(playB, function(){
        if(playing){ stopPlay(); return; }
        playing = true;
        playB.textContent = T('screen.trace.stop');
        idx = 0; paint(); playStep();
      });

      var memHow = api.el('p', 'hint mem-how hidden', T('screen.trace.hidHow'));
      c.appendChild(memHow);
      var memRow = api.el('div', 'btn-row mem-row hidden');
      var overB = api.el('button', 'btn primary mem-over', T('screen.trace.overlay'));
      var memClearB = api.el('button', 'btn mem-clear', T('screen.trace.clear'));
      var showB = api.el('button', 'btn mem-show', T('screen.trace.showModel'));
      memRow.appendChild(overB); memRow.appendChild(memClearB); memRow.appendChild(showB);
      c.appendChild(memRow);
      function setMemory(on){
        stopPlay();
        clearCanvas();
        stage.classList.remove('trace-ok'); stage.classList.remove('trace-over');
        stage.classList.toggle('trace-mem', on);
        bigChar.classList.toggle('mem-hide', on);
        [lbl, how, row1, row2, row3].forEach(function(e){ e.classList.toggle('hidden', on); });
        memHow.classList.toggle('hidden', !on);
        memRow.classList.toggle('hidden', !on);
        doneMsg.classList.add('hidden'); after.classList.add('hidden');
        if(!on) paint();
      }
      api.Tap.bind(hideB, function(){ setMemory(true); });
      api.Tap.bind(showB, function(){ setMemory(false); });
      api.Tap.bind(memClearB, function(){ clearCanvas(); stage.classList.remove('trace-over'); });
      api.Tap.bind(overB, function(){
        paths.forEach(function(p){
          p.setAttribute('class', 'st-over');
          p.style.transition = 'none'; p.style.strokeDasharray = ''; p.style.strokeDashoffset = '';
        });
        stage.classList.add('trace-over');
      });

      /* できた → きょうの字に入れる(重複は入れない)。そのあと「いれました」の一文と「つぎの字へ / いちらんへ」を出す
         (トーストだと、出てきたばかりのボタンの上に重なるので、ボタンの上に一文で出す) */
      var doneMsg = api.el('p', 'trace-done-msg hidden', T('screen.trace.doneToast'));
      doneMsg.setAttribute('role', 'status');
      c.appendChild(doneMsg);
      var after = api.el('div', 'btn-row hidden');
      var nextCharB = api.el('button', 'btn primary', T('screen.trace.nextChar') + ' ' + FWD);
      var toListB = api.el('button', 'btn', T('screen.trace.toList'));
      /* れんしゅうする字から来たときは、その字の並び(書き順データにある字だけ) */
      function mineSeq(){
        var m = api.load('from', null) === 'mine' ? api.load('mine', null) : null;
        if(!Array.isArray(m)) return [];
        var all = window.MOJI_KANJI || [], out = [];
        m.forEach(function(ch){
          for(var i = 0; i < all.length; i++) if(all[i].char === ch){ if(out.indexOf(all[i]) < 0) out.push(all[i]); break; }
        });
        return out.indexOf(found.k) >= 0 ? out : [];
      }
      if(mineSeq().length) c.insertBefore(api.el('p', 'hint mine-next', T('screen.trace.mineNext')), head);
      api.Tap.bind(nextCharB, function(){
        /* 同じ年の中で次の字。年の最後の字の次は、同じ年の最初の字(% で戻る) */
        var data = mineSeq();
        if(!data.length) data = (window.MOJI_KANJI || []).filter(function(x){ return x.grade === found.k.grade; });
        var n = data[(data.indexOf(found.k) + 1) % data.length];
        if(n){ api.save('cur', n.code); api.go('trace'); }
      });
      api.Tap.bind(toListB, function(){ api.go('list'); });
      after.appendChild(nextCharB); after.appendChild(toListB);
      c.appendChild(after);

      api.Tap.bind(doneB, function(){
        stopPlay();
        var t = api.load('today', null);
        if(!t || t.d !== todayKey() || !Array.isArray(t.list)) t = { d: todayKey(), list: [] };
        if(t.list.indexOf(k.char) < 0) t.list.push(k.char);
        if(!api.save('today', t)){ api.toast(T('common.storageFull')); return; }
        /* 静かな手応え(点数・音なし・0.5.10): お手本の線と台の枠を、ゆびの線と同じ緑にやわらかく変える。
           動きを減らす設定ならすぐ切りかえる。いまの画が動いている途中でも、その動き(stroke-dashoffset)は止めずに続ける */
        try{
          var calm = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
          paths.forEach(function(p, i){
            var tr = calm ? [] : ['stroke .6s ease'];
            if(i === idx && p.style.strokeDasharray) tr.unshift('stroke-dashoffset 1.3s ease-out');
            p.style.transition = tr.length ? tr.join(', ') : 'none';
          });
        }catch(_){}
        stage.classList.add('trace-ok');
        doneMsg.classList.remove('hidden');
        after.classList.remove('hidden');
        try{ after.scrollIntoView({ block:'nearest' }); }catch(_){}
      });

      /* 初回描画(レイアウト確定後に canvas を実寸に) */
      paint();
      if(typeof requestAnimationFrame === 'function') requestAnimationFrame(fit); else fit();
    },
    /* Android の戻るボタン(Play版・2026-09-29 点検): 読み上げの途中なら止めてから、来た画面へ(false=共通の動き)。
       止めないと、画面は一覧に戻っても声だけ続く(Play版は端末の読み上げなので、アプリを後ろに下げても続く)。
       何画めかは画面の中の進み具合なので、戻るでは画を戻さない(画を戻すのは「まえの画」) */
    back: function(api){
      clearTimeout(playTimer); playTimer = 0;
      try{ if(api && typeof api.stopSpeak === 'function') api.stopSpeak(); }catch(_){}
      return false;
    }
  });
})();
