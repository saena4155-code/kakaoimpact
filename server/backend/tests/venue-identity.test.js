"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { resolveVenue } = require("../venue-identity");

const catalog = [
  {id:"main",name:"예술미술관",api_address:"서울 종로구 예술로 2",catalog_region:"서울",catalog_aliases:'["서울예술미술관"]'},
  {id:"branch",name:"예술미술관 분관",api_address:"서울 종로구 예술로 20",catalog_region:"서울"},
  {id:"wing",name:"예술미술관 2관",api_address:"서울 종로구 예술로 3",catalog_region:"서울"},
];
const makeFields = (venue,address="",extra={}) => ({venue:{value:venue},region:{value:"서울"},address:{value:address},...extra});

test("keeps room labels as detail and retains distinct annexes", () => {
  const result=resolveVenue(makeFields("서울예술미술관 지하 1층 전시실"),catalog);
  assert.equal(result.facility.id,"main");
  assert.equal(result.room,"지하 1층 전시실");
  assert.equal(resolveVenue(makeFields("예술미술관 분관 1층"),catalog).facility.id,"branch");
  assert.equal(resolveVenue(makeFields("예술미술관 2관 기획전시실"),catalog).facility.id,"wing");
  assert.equal(resolveVenue(makeFields("예술미술관 별관 1층"),catalog).facility,undefined);
});

test("rejects address conflict and preserves an online event's venue type", () => {
  assert.equal(resolveVenue(makeFields("예술미술관 1층","서울 종로구 예술로 20"),catalog).kind,"review");
  assert.equal(resolveVenue(makeFields("온라인 전시"),catalog).kind,"online");
  assert.equal(resolveVenue(makeFields("10:00~18:00 (금요일 21:00까지)"),catalog).kind,"unresolved");
  assert.equal(resolveVenue(makeFields("10:00~18:00","서울 종로구 예술로 2",{venueOfficialName:{value:"예술미술관"}}),catalog).facility.id,"main");
});
