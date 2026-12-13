const test = require("node:test");
const assert = require("node:assert/strict");
const { profileName, postKey, imageUrl, bestImage, collectGrid } = require("../instagram.js");
const base = "https://www.instagram.com/example/";
const cdn = "https://scontent.cdninstagram.com/v/";
const options = { includeImages: true, excludeSmall: true, excludeThumbs: true };
function img(name, width = 320, srcset = "") {
  return { naturalWidth: width, naturalHeight: width, width, currentSrc: cdn + name + ".jpg", getAttribute: key => key === "srcset" ? srcset : "" };
}
function anchor(href, images, video = false) { return { getAttribute: () => href, querySelector: () => video ? {} : null, querySelectorAll: () => images }; }
test("profile and post identity; reject unsupported paths and hosts", () => {
  assert.equal(profileName(base), "example");
  assert.equal(profileName("https://www.instagram.com/explore/"), "");
  assert.equal(profileName(base + "reels/"), "");
  assert.equal(postKey("/example/p/AbC/?x=1", base, "example"), "p/AbC");
  assert.equal(postKey("/other/p/AbC/", base, "example"), "");
  assert.equal(postKey("/reel/AbC/", base, "example"), "");
  assert.equal(postKey("/reel/AbC/", base, "example", false), "reel/AbC");
  assert.equal(imageUrl("https://cdninstagram.com.evil.test/a.jpg", base), "");
  assert.equal(imageUrl(cdn + "a.jpg?token=1", base), cdn + "a.jpg?token=1");
});
test("largest advertised image, exclude tiny images, deduplicate posts", () => {
  const seen = new Map();
  collectGrid({ querySelectorAll: () => [
    anchor("/p/ABC/", [img("small", 320, cdn + "large.jpg 1080w, " + cdn + "small.jpg 320w")]),
    anchor("/example/p/ABC/", [img("preview")]), anchor("/p/DEF/", [img("icon", 50)]),
    anchor("/p/VIDEO/", [img("video")], true), anchor("/example/", [img("avatar")]), anchor("/p/XYZ/", [img("second")])
  ] }, base, "example", options, seen);
  assert.deepEqual([...seen.keys()], ["p/ABC", "p/XYZ"]);
  assert.equal(seen.get("p/ABC").url, cdn + "large.jpg");
  assert.equal(bestImage(img("tiny", 30), base), null);
});
