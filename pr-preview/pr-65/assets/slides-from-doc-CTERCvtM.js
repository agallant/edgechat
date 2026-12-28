import{t as e}from"./markdown-it-Da2sTXdz.js";import{a as t,i as n,o as r}from"./index-raQ3DIPw.js";var i=new e({html:!0}),a=6,o=140,s=12;function c(e){let n=t(e),r=/^.+?[.!?…](?=\s|$)/.exec(n),i=r?r[0]:n;return i.length>o?`${i.slice(0,139).replace(/\s+\S*$/,``)}…`:i}function l(e,t){let[n,r]=t.map??[0,0];return e.slice(n,r).join(`
`).trimEnd()}function u(e){return t(r(e?.content??``))}function d(e,o){let d=o.split(`
`),f=i.parse(o,{}),p={heading:``,bullets:[],blocks:[]},m=[],h=p,g=0;for(let e=0;e<f.length;e++){let t=f[e];if((t.type===`bullet_list_open`||t.type===`ordered_list_open`)&&g++,(t.type===`bullet_list_close`||t.type===`ordered_list_close`)&&g--,t.type===`heading_open`){let n=u(f[e+1]);t.tag===`h1`||t.tag===`h2`?(h={heading:n,bullets:[],blocks:[]},m.push(h)):n&&h.bullets.push(`**${n}**`),e+=2}else if(t.type===`paragraph_open`){let n=f[e+1];if(n?.children?.length===1&&n.children[0]?.type===`image`)h.blocks.push(r(l(d,t)));else if(g===1)f[e-1]?.type===`list_item_open`&&h.bullets.push(c(u(n)));else if(g===0){let e=c(u(n));e&&h.bullets.push(e)}e+=2}else if(t.type===`html_block`){let e=c(r(t.content));g===0&&e&&h.bullets.push(e)}else if(g===0&&(t.type===`fence`||t.type===`code_block`))t.content.split(`
`).length-1<=s&&h.blocks.push(l(d,t));else if(g===0&&t.type===`table_open`){let e=r(l(d,t));e.split(`
`).length<=8&&h.blocks.push(e)}}let _=[],v=p.bullets[0];_.push(`<!-- _class: lead -->\n\n# ${t(e)||`Title`}${v?`\n\n${v}`:``}`);let y={...p,bullets:p.bullets.slice(1)};for(let e of[y,...m]){if(!e.heading&&!e.bullets.length&&!e.blocks.length)continue;let t=[];e.heading&&t.push(`## ${e.heading}`);let n=e.bullets.filter(Boolean).slice(0,a);n.length&&t.push(n.map(e=>`- ${e}`).join(`
`));let[r,...i]=e.blocks;r&&t.push(r),_.push(t.join(`

`));for(let t of i)_.push(`${e.heading?`## ${e.heading} (cont.)\n\n`:``}${t}`)}return _.length===1&&_.push(`## First point

- `),`${n}\n${_.join(`

---

`)}\n`}export{d as docToSlides};