/*!
 * 本地存储：IndexedDB 优先，失败时退到 localStorage（file:// 等场景）
 */
(function (g) {
  'use strict';

  var DB_NAME = 'bili-cache-manager';
  var VER = 1;
  var STORES = ['marks', 'progress', 'kv'];

  var dbp = null;
  var fallingBack = false;

  function openIdb() {
    return new Promise(function (resolve, reject) {
      if (!g.indexedDB) return reject(new Error('no-indexeddb'));
      var req;
      try { req = g.indexedDB.open(DB_NAME, VER); }
      catch (e) { return reject(e); }
      req.onupgradeneeded = function () {
        var db = req.result;
        STORES.forEach(function (s) {
          if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
        });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('idb-error')); };
      req.onblocked = function () { reject(new Error('idb-blocked')); };
    });
  }

  function lsKey(store, id) { return 'bcm/' + store + '/' + id; }

  function lsAll(store) {
    var out = [];
    var prefix = 'bcm/' + store + '/';
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(prefix) === 0) {
          try { out.push(JSON.parse(localStorage.getItem(k))); } catch (e) { /* skip */ }
        }
      }
    } catch (e) { /* localStorage 不可用 */ }
    return out;
  }

  function init() {
    if (dbp) return dbp;
    dbp = openIdb().catch(function (err) {
      fallingBack = true;
      if (g.console) console.warn('[DB] 使用 localStorage 兜底：', err && err.message);
      return null;
    });
    return dbp;
  }

  /**
   * 开事务并返回 { os, tx, done }。
   * 写入必须等 tx.oncomplete 才算落盘 —— 之前 put 完立刻 resolve，
   * 批量写几百条分组后如果马上杀进程，可能只落了一部分。
   */
  function store(name, mode) {
    return init().then(function (db) {
      if (!db) throw new Error('fallback');
      var tx = db.transaction(name, mode);
      return {
        os: tx.objectStore(name),
        tx: tx,
        done: new Promise(function (resolve, reject) {
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () { reject(tx.error || new Error('tx-error')); };
          tx.onabort = function () { reject(tx.error || new Error('tx-abort')); };
        })
      };
    });
  }

  function reqPromise(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function get(storeName, id) {
    return store(storeName, 'readonly')
      .then(function (t) { return reqPromise(t.os.get(id)); })
      .catch(function () {
        try {
          var raw = localStorage.getItem(lsKey(storeName, id));
          return raw ? JSON.parse(raw) : undefined;
        } catch (e) { return undefined; }
      });
  }

  function all(storeName) {
    return store(storeName, 'readonly')
      .then(function (t) { return reqPromise(t.os.getAll()); })
      .catch(function () { return lsAll(storeName); });
  }

  function put(storeName, value) {
    return store(storeName, 'readwrite')
      .then(function (t) {
        t.os.put(value);
        return t.done;
      })
      .catch(function () {
        try {
          localStorage.setItem(lsKey(storeName, value.id), JSON.stringify(value));
          return true;
        } catch (e) { return false; }
      });
  }

  function puts(storeName, values) {
    if (!values || !values.length) return Promise.resolve(true);
    return store(storeName, 'readwrite')
      .then(function (t) {
        values.forEach(function (v) { t.os.put(v); });
        return t.done;      // 等提交完成
      })
      .catch(function () {
        try {
          values.forEach(function (v) { localStorage.setItem(lsKey(storeName, v.id), JSON.stringify(v)); });
          return true;
        } catch (e) { return false; }
      });
  }

  function del(storeName, id) {
    return store(storeName, 'readwrite')
      .then(function (t) {
        t.os.delete(id);
        return t.done;
      })
      .catch(function () {
        try { localStorage.removeItem(lsKey(storeName, id)); } catch (e) { /* ignore */ }
        return true;
      });
  }

  function clear(storeName) {
    return store(storeName, 'readwrite')
      .then(function (t) {
        t.os.clear();
        return t.done;
      })
      .catch(function () {
        try {
          var prefix = 'bcm/' + storeName + '/';
          var keys = [];
          for (var i = 0; i < localStorage.length; i++) {
            var k = localStorage.key(i);
            if (k && k.indexOf(prefix) === 0) keys.push(k);
          }
          keys.forEach(function (k) { localStorage.removeItem(k); });
        } catch (e) { /* ignore */ }
        return true;
      });
  }

  g.DB = {
    init: init,
    get: get,
    all: all,
    put: put,
    puts: puts,
    del: del,
    clear: clear,
    isFallback: function () { return fallingBack; }
  };
})(window);
