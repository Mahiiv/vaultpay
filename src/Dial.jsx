import React from 'react'

const range=n=>Array.from({length:n},(_,i)=>i)
function Ticks({count,radius,len,thickness=1,major=10,color='#fff'}) {
  return range(count).map(i=><line key={i} transform={'rotate('+i*360/count+')'}
    y1={-radius} y2={-radius+len*(i%major===0?2.35:i%5===0?1.6:1)} stroke={color}
    strokeWidth={i%major===0?thickness*1.7:thickness} />)
}

// Separate concentric scales keep marks and numerals aligned at any size.
export default function Dial(){
  return <div className="art" aria-hidden="true">
    <div className="drawing">
      <svg viewBox="-340 -340 680 680">
        <g opacity=".27" stroke="white" fill="none" strokeWidth=".7">
          {[240,266,312,395,480].map(r=><circle key={r} r={r}/>)}
          {range(4).map(i=><path key={i} transform={'rotate('+i*45+')'} d="M0 -780V780" strokeDasharray="3 6"/>)}
          <Ticks count={360} radius={311} len={5} major={15}/>
        </g>
        <g opacity=".7">{[0,90,180,270].map(i=><path key={i} transform={'rotate('+i+')'}
          d="M-7 -266H7M0 -259V-273" stroke="white" strokeWidth="1.5"/>)}</g>
        <circle r="236" fill="none" stroke="#fff" strokeOpacity=".17" strokeDasharray="1 5" strokeWidth="3"/>
      </svg>
      <div className="metal base"><div className="metal rim">
        <div className="face">
          <svg className="scale" viewBox="-220 -220 440 440">
            <g transform="rotate(-32)">
              <Ticks count={100} radius={207} len={10} thickness={1.7} color="#d3e2ff"/>
              {range(10).map(i=><text key={i} transform={'rotate('+36*i+')'} x="0" y="-161" textAnchor="middle" fill="white" fontSize="21" fontWeight="550">{i*10}</text>)}
            </g>
            <path fill="#87ebff" d="M-6 -219H6L0 -204Z"/>
          </svg>
          <div className="metal grip"><div className="metal cap">
            <svg viewBox="0 0 100 100">
              <path d="M35 47V36a15 15 0 0 1 30 0v11" fill="none" stroke="#263658" strokeWidth="6"/>
              <rect x="27" y="43" width="46" height="35" rx="7" fill="#1c2d4f"/>
              <path d="M48 62a5 5 0 1 1 4 0L53 69H47Z" fill="#e4efff"/>
            </svg>
          </div></div>
        </div>
      </div></div>
    </div>
    <div className="artTitle"><b className="nexus">N</b>Nexus Corporate Services</div>
    <div className="artFoot"><span>New York, NY</span><span>Financial Core &nbsp; / &nbsp; 01</span></div>
  </div>
}
