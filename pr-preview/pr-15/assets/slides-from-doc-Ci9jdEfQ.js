import{t as e}from"./markdown-it-DbRyxoUN.js";import{a as t,i as n,r}from"./index-C49BxecQ.js";var i=new e({html:!0}),a=6,o=140,s=12;function c(e){let t=n(e),r=/^.+?[.!?…](?=\s|$)/.exec(t),i=r?r[0]:t;return i.length>o?`${i.slice(0,139).replace(/\s+\S*$/,``)}…`:i}function l(e,t){let[n,r]=t.map??[0,0];return e.slice(n,r).join(`
`).trimEnd()}function u(e){return n(t(e?.content??``))}function d(e,o){let d=o.split(`
`),f=i.parse(o,{}),p={heading:``,bullets:[],blocks:[]},m=[],h=p,g=0;for(let e=0;e<f.length;e++){let n=f[e];if((n.type===`bullet_list_open`||n.type===`ordered_list_open`)&&g++,(n.type===`bullet_list_close`||n.type===`ordered_list_close`)&&g--,n.type===`heading_open`){let t=u(f[e+1]);n.tag===`h1`||n.tag===`h2`?(h={heading:t,bullets:[],blocks:[]},m.push(h)):t&&h.bullets.push(`**${t}**`),e+=2}else if(n.type===`paragraph_open`){let r=f[e+1];if(r?.children?.length===1&&r.children[0]?.type===`image`)h.blocks.push(t(l(d,n)));else if(g===1)f[e-1]?.type===`list_item_open`&&h.bullets.push(c(u(r)));else if(g===0){let e=c(u(r));e&&h.bullets.push(e)}e+=2}else if(n.type===`html_block`){let e=c(t(n.content));g===0&&e&&h.bullets.push(e)}else if(g===0&&(n.type===`fence`||n.type===`code_block`))n.content.split(`
`).length-1<=s&&h.blocks.push(l(d,n));else if(g===0&&n.type===`table_open`){let e=t(l(d,n));e.split(`
`).length<=8&&h.blocks.push(e)}}let _=[],v=p.bullets[0];_.push(`<!-- _class: lead -->\n\n# ${n(e)||`Title`}${v?`\n\n${v}`:``}`);let y={...p,bullets:p.bullets.slice(1)};for(let e of[y,...m]){if(!e.heading&&!e.bullets.length&&!e.blocks.length)continue;let t=[];e.heading&&t.push(`## ${e.heading}`);let n=e.bullets.filter(Boolean).slice(0,a);n.length&&t.push(n.map(e=>`- ${e}`).join(`
`));let[r,...i]=e.blocks;r&&t.push(r),_.push(t.join(`

`));for(let t of i)_.push(`${e.heading?`## ${e.heading} (cont.)\n\n`:``}${t}`)}return _.length===1&&_.push(`## First point

- `),`${r}\n${_.join(`

---

`)}\n`}export{d as docToSlides};