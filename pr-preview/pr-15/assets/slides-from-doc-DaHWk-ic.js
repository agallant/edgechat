import{t as e}from"./markdown-it-DbRyxoUN.js";import{i as t,r as n}from"./index-3LS7d5Lf.js";var r=new e({html:!1}),i=6,a=140,o=12;function s(e){let n=t(e),r=/^.+?[.!?…](?=\s|$)/.exec(n),i=r?r[0]:n;return i.length>a?`${i.slice(0,139).replace(/\s+\S*$/,``)}…`:i}function c(e,t){let[n,r]=t.map??[0,0];return e.slice(n,r).join(`
`).trimEnd()}function l(e){return t(e?.content??``)}function u(e,a){let u=a.replace(/<!--[\s\S]*?-->/g,``),d=u.split(`
`),f=r.parse(u,{}),p={heading:``,bullets:[],blocks:[]},m=[],h=p,g=0;for(let e=0;e<f.length;e++){let t=f[e];if((t.type===`bullet_list_open`||t.type===`ordered_list_open`)&&g++,(t.type===`bullet_list_close`||t.type===`ordered_list_close`)&&g--,t.type===`heading_open`){let n=l(f[e+1]);t.tag===`h1`||t.tag===`h2`?(h={heading:n,bullets:[],blocks:[]},m.push(h)):n&&h.bullets.push(`**${n}**`),e+=2}else if(t.type===`paragraph_open`){let n=f[e+1];if(n?.children?.length===1&&n.children[0]?.type===`image`)h.blocks.push(c(d,t));else if(g===1)f[e-1]?.type===`list_item_open`&&h.bullets.push(s(l(n)));else if(g===0){let e=s(l(n));e&&h.bullets.push(e)}e+=2}else if(g===0&&(t.type===`fence`||t.type===`code_block`))t.content.split(`
`).length-1<=o&&h.blocks.push(c(d,t));else if(g===0&&t.type===`table_open`){let e=c(d,t);e.split(`
`).length<=8&&h.blocks.push(e)}}let _=[],v=p.bullets[0];_.push(`<!-- _class: lead -->\n\n# ${t(e)||`Title`}${v?`\n\n${v}`:``}`);let y={...p,bullets:p.bullets.slice(1)};for(let e of[y,...m]){if(!e.heading&&!e.bullets.length&&!e.blocks.length)continue;let t=[];e.heading&&t.push(`## ${e.heading}`);let n=e.bullets.filter(Boolean).slice(0,i);n.length&&t.push(n.map(e=>`- ${e}`).join(`
`));let[r,...a]=e.blocks;r&&t.push(r),_.push(t.join(`

`));for(let t of a)_.push(`${e.heading?`## ${e.heading} (cont.)\n\n`:``}${t}`)}return _.length===1&&_.push(`## First point

- `),`${n}\n${_.join(`

---

`)}\n`}export{u as docToSlides};