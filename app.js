"use strict";
const viewer = new URL("./viewer.html", document.baseURI);
viewer.search = location.search;
viewer.hash = location.hash;
location.replace(viewer.href);
