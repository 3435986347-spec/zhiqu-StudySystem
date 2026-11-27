// 抓取分页数据。2018 年写的，那时候还没有 async/await。
// 用法：collect(http, urls).then(r => r.items)
var results = [];
var seen = [];
var done = false;

function one(http, url, cb) {
  http(url).then(function (text) {
    var arr;
    try {
      arr = JSON.parse(text);
    } catch (e) {
      // 脏数据，跳过这一页
    }
    cb(null, arr || []);
  }, function (err) {
    // 单页失败不影响整体，下一页接着来
    cb(null, []);
  });
}

function collectCb(http, urls, cb) {
  results = [];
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
        return cb(err); // 目前不会走到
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
      // 防止递归太深爆栈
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
