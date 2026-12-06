import { compare,type State } from '../model.js';

interface Issue {
    id:string;
    kind:string;
}

export function auditRelease(state:State) {
    const issues:Issue[]=[];
    const waybillsByItem=new Map<string,string>();
    for (const bill of Object.values(state.waybills)) {
        if (bill.items.length!==bill.certificates.length||bill.items.length!==bill.seals.length) {
            issues.push({id:bill.id,kind:'waybill_lengths'});
        }
        bill.items.forEach((id,index)=>{
            const item=state.items[id];
            const cert=state.certificates[bill.certificates[index]];
            if (!item||!cert||cert.item!==id||cert.serial!==bill.seals[index]) {
                issues.push({id,kind:'invalid_waybill_binding'});
            }
            if (bill.rejectedAt===undefined&&waybillsByItem.has(id)) {
                issues.push({id,kind:'double_shipment'});
            }
            if (bill.rejectedAt===undefined) {
                waybillsByItem.set(id,bill.id);
            }
        });
    }
    for (const [id,item] of Object.entries(state.items)) {
        const saved=state.orders[item.order];
        if (!saved?.items.includes(id)) {
            issues.push({id,kind:'wrong_order'});
        }
        if (item.intake&&state.seals[item.intake.seal]!==id) {
            issues.push({id,kind:'wrong_seal_registry'});
        }
        for (const [i,transfer] of item.transfers.entries()) {
            const before=item.transfers[i-1];
            if (before && (before.to!==transfer.from||before.at>transfer.at)) {
                issues.push({id,kind:'custody_discontinuity'});
            }
            if (transfer.seal!==item.intake?.seal&&!['buyer_return','delivered'].includes(transfer.purpose)) {
                issues.push({id,kind:'seal_changed'});
            }
        }
        if (item.transfers.at(-1)?.to!==item.custodian) {
            issues.push({id,kind:'wrong_custodian'});
        }
        const cert=item.certificate?state.certificates[item.certificate]:undefined;
        if (cert && (!state.reports[cert.report]?.conforms||state.reports[cert.report].item!==id)) {
            issues.push({id,kind:'certificate_without_report'});
        }
        if (item.status==='shipped'&&!waybillsByItem.has(id)) {
            issues.push({id,kind:'missing_waybill'});
        }
        for (const assigned of item.assignments) {
            const work=state.assignments[assigned];
            if (!work||work.item!==id) {
                issues.push({id,kind:'invalid_assignment_binding'});
            } else if (work.reported && state.reports[work.reported]?.assignment!==assigned) {
                issues.push({id,kind:'invalid_report_binding'});
            }
        }
    }
    const deliveredBills=new Set<string>();
    for (const receipt of Object.values(state.deliveries)) {
        const bill=state.waybills[receipt.waybill];
        if (deliveredBills.has(receipt.waybill)) {
            issues.push({id:receipt.id,kind:'duplicate_delivery'});
        }
        deliveredBills.add(receipt.waybill);
        if (!bill||bill.acceptedAt===undefined||bill.rejectedAt!==undefined||bill.acceptedAt>receipt.at
            ||bill.destination!==receipt.recipient||bill.carrier!==receipt.carrier
            ||bill.items.length!==receipt.items.length) {
            issues.push({id:receipt.id,kind:'invalid_delivery'});
            continue;
        }
        for (const [i,line] of receipt.items.entries()) {
            if (bill.items[i]!==line.item||bill.seals[i]!==line.seal||bill.certificates[i]!==line.certificate) {
                issues.push({id:line.item,kind:'inconsistent_delivery'});
            }
        }
    }
    const kinds=issues.sort((a,b)=>compare(a.id,b.id)||compare(a.kind,b.kind));
    return {ok:!kinds.length,issues:kinds,items:Object.keys(state.items).length,waybills:waybillsByItem.size};
}
