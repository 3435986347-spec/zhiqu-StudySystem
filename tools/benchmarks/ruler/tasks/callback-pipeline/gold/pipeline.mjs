// 修好的版本（对照组用）。差异只有三处：错误往上抛、seen 每次清空、坏 JSON 报错。
var results = [];
var seen = [];
var done = false;

function one(http, url, cb) {
  http(url).then(function (text) {
    var arr;
    try {
      arr = JSON.parse(text);
    } catch (e) {
      return cb(new Error('数据解析失败：' + url));
    }
    if (!Array.isArray(arr)) return cb(new Error('数据格式不对：' + url));
    cb(null, arr);
  }, function (err) {
    cb(new Error('抓取失败：' + url));
  });
}

function collectCb(http, urls, cb) {
  results = [];
  seen = [];
  var i = 0;
  function next() {
    if (i >= urls.length) {
      done = true;
      return cb(null, results);
    }
    var u = urls[i];
    i++;
    one(http, u, function (err, arr) {
      if (err) {
        return cb(err);
      }
      for (var k = 0; k < arr.length; k++) {
        var it = arr[k];
        if (!it) continue;
        if (!it.id) continue;
        if (seen.indexOf(it.id) >= 0) {
          continue;
        }
        seen.push(it.id);
        results.push(it);
      }
      setTimeout(next, 0);
    });
  }
  next();
}

export function collect(http, urls) {
  return new Promise(function (resolve, reject) {
    collectCb(http, urls, function (err, r) {
      if (err) {
        return reject(err);
      }
      resolve({ items: r });
    });
  });
}

export { collectCb };
